//! The job beside its asker. The caller names a delegation, never the chat to open.
use crate::broker::Identity;
use crate::front::{ChatKey, Computer, Pin};
use cadrega_core_client::{ChatAddress, Conversation, DelegationId};
use serde_json::Value;

/// A full snapshot belongs to one visit, including the helper and catalog incarnation that served it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Visit {
    owner: ChatKey,
    remote: Option<(u64, Identity, u64)>,
}

#[derive(Clone, Debug)]
pub(super) struct Row {
    pub id: DelegationId,
    pub name: String,
    title: String,
    pub orchestra: bool,
    state: &'static str,
    destination: Option<ChatAddress>,
}

impl Row {
    fn read(value: &Value) -> Option<Self> {
        let id = DelegationId::new(value.get("delegationId")?.as_str()?)?;
        let pin = Pin::new(value.get("targetPin")?.as_str()?)?;
        let name = value.get("targetName")?.as_str()?;
        if name.encode_utf16().count() > 64 { return None; }
        let destination = match value.get("jobChatId") {
            None => None,
            Some(chat) => Some(ChatAddress::new(pin.as_str(), chat.as_str()?)?),
        };
        let key = value["orchestraKey"].as_str().filter(|v| !v.is_empty() && v.encode_utf16().count() <= 256);
        let title = value["jobTitle"].as_str().filter(|v| !v.trim().is_empty()).or(key).unwrap_or("");
        let state = match value["phase"].as_str() {
            Some("waitingForPerson") => cadrega_i18n::t("shell.orchestra.forYou"),
            Some("done") => cadrega_i18n::t("shell.remote.finished"),
            Some("failed") => cadrega_i18n::t("shell.remote.error"),
            Some("stopped") => cadrega_i18n::t("shell.remote.stopped"),
            _ if value["reach"] == "unreachable" => cadrega_i18n::t("shell.remote.offline"),
            Some("working") => cadrega_i18n::t("shell.sidebar.running"),
            _ => cadrega_i18n::t("shell.remote.waiting"),
        };
        Some(Self { id, name: name.into(), title: title.chars().take(256).collect(), orchestra: key.is_some(), state, destination })
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Summary {
    pub planned: usize,
    pub independent: Vec<Assignment>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Assignment {
    pub id: String,
    pub label: String,
    pub state: &'static str,
}

#[derive(Default)]
pub(crate) struct Watch {
    visit: Option<Visit>,
    number: u64,
    revision: Option<u64>,
    rows: Option<Vec<Row>>,
    // Keep only the labels of the last valid snapshot for the passive overview.
    labels: Option<(ChatKey, std::collections::HashMap<DelegationId, String>)>,
}

impl Watch {
    fn change(&mut self, visit: Option<Visit>) -> bool {
        if self.visit == visit { return false; }
        self.visit = visit;
        self.number += 1;
        self.revision = None;
        self.rows = None;
        true
    }

    fn replace(&mut self, visit: &Visit, number: u64, revision: u64, rows: &[Value]) -> bool {
        if self.visit.as_ref() != Some(visit) || number != self.number || revision > super::MAX_GENERATION
            || self.revision.is_some_and(|previous| revision < previous || revision == previous && self.rows.is_some()) { return false; }
        self.revision = Some(revision);
        self.rows = (rows.len() <= 256).then(|| {
            let mut unique = std::collections::HashSet::new();
            rows.iter().map(|value| {
                let row = Row::read(value)?;
                unique.insert(row.id.clone()).then_some(row)
            }).collect::<Option<Vec<_>>>()
        }).flatten();
        if let Some(rows) = &self.rows {
            self.labels = Some((visit.owner.clone(), rows.iter().map(|row| {
                let name = if row.orchestra && !row.title.is_empty() { format!("{} · {}", row.title, row.name) }
                    else { cadrega_i18n::tf("shell.remote.delegatedTo", &[("value", &(row.name).to_string())]) };
                (row.id.clone(), name)
            }).collect()));
        }
        true
    }

    pub(super) fn rows(&self, owner: &ChatKey) -> Option<&[Row]> {
        if &self.visit.as_ref()?.owner != owner { return None; }
        self.rows.as_deref()
    }

    pub(crate) fn planned(&self, owner: &ChatKey, id: &str) -> bool {
        self.rows(owner).is_some_and(|rows| rows.iter().any(|r| r.orchestra && r.id.as_str() == id))
    }

    /// A handoff pauses the watch before the first frame of the transition.
    /// Keep the same chat's last presentation until the first reply. A real
    /// empty or invalid reply clears it. Actions still require live rows.
    pub(crate) fn card_summary(&self, owner: &ChatKey, moving: bool, last: &Summary) -> Summary {
        if self.visit.as_ref().map_or(moving, |v| v.owner == *owner && self.revision.is_none()) {
            return last.clone();
        }
        self.summary(owner)
    }

    fn summary(&self, owner: &ChatKey) -> Summary {
        let mut summary = Summary::default();
        for row in self.rows(owner).unwrap_or_default() {
            if row.orchestra {
                summary.planned += 1;
            } else {
                let label = if row.title.is_empty() { format!("{} · {}", row.name, summary.independent.len() + 1) }
                    else { format!("{} · {}", row.title, row.name) };
                summary.independent.push(Assignment { id: row.id.as_str().into(), label, state: row.state });
            }
        }
        summary
    }

    pub(super) fn tab_label(&self, owner: &ChatKey, delegation: &DelegationId) -> Option<&str> {
        let (asking, names) = self.labels.as_ref()?;
        if asking != owner { return None; }
        names.get(delegation).map(String::as_str)
    }

    pub(crate) fn observation(&self) -> Value {
        let Some(visit) = self.visit.as_ref() else { return Value::Null };
        serde_json::json!({"owner":visit.owner.text(),"watch":self.number,"revision":self.revision,
            "delegations":self.rows.as_ref().map(|rows| rows.iter().map(|row| row.id.as_str()).collect::<Vec<_>>())})
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SideBinding {
    pub owner: ChatKey,
    pub target: ChatKey,
    pub relation: super::Kind,
    pub exposure: u64,
}

#[derive(Debug)]
pub(crate) enum JobRelease { ReaderLeft, ReaderRenewed, KeyboardLeft, DocumentChanged }

impl SideBinding {
    /// The target lives in its Computer's document. The local side composer is distinct
    /// from the main composer's document even when the two Computers use the same chat id.
    pub(crate) fn target_surface(&self) -> String {
        self.target.computer().pin().map(crate::computer_helpers::page_of)
            .unwrap_or_else(|| crate::side::SIDE_COMPOSER.into())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Refusal { Pending, Unreachable, Mismatch, Withdrawn }

impl Refusal {
    pub fn words(self) -> &'static str {
        match self {
            Self::Pending => cadrega_i18n::t("shell.remote.awaitingConfirmation"),
            Self::Unreachable => cadrega_i18n::t("shell.sidebar.computerUnavailableRightNow"),
            Self::Mismatch => cadrega_i18n::t("shell.remote.theJobsOriginDoesntMatch"),
            Self::Withdrawn => cadrega_i18n::t("shell.remote.thisJobIsNoLonger"),
        }
    }
}

/// The destination has to be read independently on its own Computer. Display names, titles,
/// the link's reach, phase and Stop subject give the window no authority to open it.
fn prove<'a>(
    owner: &ChatKey, row: &Row, self_pin: Option<&Pin>, exposure: u64,
    read: impl FnOnce(&ChatKey) -> Result<(Computer, &'a Conversation), Refusal>,
) -> Result<SideBinding, Refusal> {
    let address = row.destination.as_ref().ok_or(Refusal::Pending)?;
    let target = address.in_window(self_pin).ok_or(Refusal::Pending)?;
    if owner.computer() == target.computer() { return Err(Refusal::Mismatch); }
    let (computer, chat) = read(&target)?;
    let origin = chat.job_origin.as_ref().ok_or(Refusal::Pending)?;
    if &computer != target.computer() || chat.id != target.id() || origin.delegation_id != row.id || !origin.asker.matches(owner, self_pin)
        || chat.orchestra.is_some() || chat.bot.is_some() || chat.group.is_some() {
        return Err(Refusal::Mismatch);
    }
    Ok(SideBinding { owner: owner.clone(), target, relation: super::Kind::Job(row.id.clone()), exposure })
}

impl crate::shell::Shell {
    /// A shielded work-page scene can distinguish a changed catalog from a lost relationship
    /// at the instant of release. All three words come from fixed sets.
    pub(crate) fn note_job_release(&self, owner: &ChatKey, target: &ChatKey, release: JobRelease) {
        if !crate::script::t4_work_pages_enabled() || owner.computer() == target.computer() { return; }
        let Some(pin) = target.computer().pin().or_else(|| owner.computer().pin()) else { return };
        let catalog = match self.paired_entry(pin) {
            None => "absent",
            Some(entry) if !entry.live => "still",
            Some(entry) if crate::paired::readable(entry).is_none() => "unconfirmed",
            Some(_) if !self.computer_reachable_now(pin) => "unreachable",
            Some(_) => "live",
        };
        let layout = self.sidebar.computers.panel(owner);
        let proof = if !self.current.is(owner) || self.switch.is_some() || self.pending_chat().is_some() { "front-changed" }
        else if self.modal() || self.pano_showing() { "covered" }
        else if let Some(super::Kind::Job(id)) = layout.as_ref().filter(|p| p.shown()).and_then(|p| p.selected()) {
            match self.job_binding(owner, id) {
                Ok(job) if &job.target == target => "confirmed",
                Ok(_) => "other-target",
                Err(Refusal::Pending) if self.delegation_visit() != self.computers.jobs.visit => "watch-changed",
                Err(Refusal::Pending) if self.computers.jobs.rows(owner).is_none() => "register-pending",
                Err(Refusal::Pending) => "proof-pending",
                Err(Refusal::Unreachable) => "unreachable",
                Err(Refusal::Mismatch) => "origin-mismatch",
                Err(Refusal::Withdrawn) => "withdrawn",
            }
        } else { "other-tab" };
        eprintln!("t4.work-release {release:?} proof={proof} catalog={catalog}");
    }

    pub(super) fn job_binding(&self, owner: &ChatKey, id: &DelegationId) -> Result<SideBinding, Refusal> {
        let visit = self.delegation_visit().filter(|v| &v.owner == owner).ok_or(Refusal::Pending)?;
        if self.computers.jobs.visit.as_ref() != Some(&visit) { return Err(Refusal::Pending); }
        let rows = self.computers.jobs.rows(owner).ok_or(Refusal::Pending)?;
        let row = rows.iter().find(|r| &r.id == id).ok_or(Refusal::Withdrawn)?;
        let self_pin = self.broker.as_ref().and_then(crate::broker::Broker::self_pin);
        prove(owner, row, self_pin, self.computers.panel_exposure + 1, |target| {
            match target.computer() {
                Computer::Here => {
                    let model = self.model.as_ref().filter(|m| m.state.is_bootstrapped() && self.helper.is_up()).ok_or(Refusal::Pending)?;
                    let chat = model.state.conversation(target.id()).ok_or(Refusal::Pending)?;
                    Ok((Computer::Here, chat))
                }
                Computer::Paired(pin) => {
                    let entry = self.paired_entry(pin).ok_or(Refusal::Unreachable)?;
                    if !self.computer_reachable_now(pin) || crate::paired::readable(entry).is_none()
                        || self.computers.is_leaving(pin, std::time::Instant::now()) { return Err(Refusal::Unreachable); }
                    let chat = entry.rows.iter().find(|chat| chat.id == target.id()).ok_or(Refusal::Pending)?;
                    Ok((Computer::Paired(entry.pin.clone()), chat))
                }
            }
        })
    }

    /// One standalone job selected in the card. Resolve again at click time,
    /// using the same two-sided proof as an opened tab, never a title or a chat id.
    pub(crate) fn open_assignment(&mut self, chat: &str, id: &str, cx: &mut gpui::Context<Self>) {
        if self.current.here_chat() == Some(chat) {
            self.request_job(id, true, cx);
        }
    }

    /// Destinations the shielded Bot panel scene can actually open from this window.
    pub(crate) fn observed_job_targets(&self, owner: &ChatKey) -> Value {
        self.computers.jobs.rows(owner).unwrap_or_default().iter().filter_map(|row| {
            let binding = self.job_binding(owner, &row.id).ok()?;
            Some((row.id.as_str().to_owned(), Value::String(binding.target.text())))
        }).collect::<serde_json::Map<_, _>>().into()
    }

    pub(crate) fn side_binding(&self, front: &crate::front::Front) -> Option<SideBinding> {
        let owner = self.native_panel_owner(front)?;
        let panel = self.window_panel(owner);
        let relation = panel.selected().filter(|_| panel.shown())?;
        match relation {
            super::Kind::Job(id) => self.job_binding(owner, id).ok(),
            super::Kind::Child(id) => {
                let entry = self.paired_entry(owner.computer().pin()?)?;
                if !super::descendant(&entry.rows, owner.id(), id) { return None; }
                let target = ChatKey::new(owner.computer().clone(), id)?;
                Some(SideBinding { owner: owner.clone(), target, relation: relation.clone(), exposure: self.computers.panel_exposure + 1 })
            }
            _ => None,
        }
    }

    pub(crate) fn exposed_job(&self) -> Option<SideBinding> {
        if self.pano_showing() || self.modal() || self.switch.is_some() || self.pending_chat().is_some() {
            return None;
        }
        self.side_binding(&self.current).filter(|side| matches!(side.relation, super::Kind::Job(_)))
    }

    /// The native Job panel temporarily occupies the local workspace's panel slot.
    pub(crate) fn native_panel_owner<'a>(&self, front: &'a crate::front::Front) -> Option<&'a ChatKey> {
        self.remote_owner(front).or_else(|| front.chat().filter(|k| k.computer().is_here()
            && self.sidebar.computers.panel(k).is_some_and(|panel| panel.shown() && matches!(panel.selected(), Some(super::Kind::Job(_))))))
    }

    pub(super) fn request_job(&mut self, id: &str, from_summary: bool, cx: &mut gpui::Context<Self>) {
        let Some(owner) = self.current.chat().cloned() else { return };
        let Some(id) = DelegationId::new(id) else { return self.stale_panel_request(cx) };
        if from_summary && !self.computers.jobs.rows(&owner).is_some_and(|rows| rows.iter().any(|r| r.id == id && !r.orchestra)) {
            return self.stale_panel_request(cx);
        }
        match self.job_binding(&owner, &id) {
            Ok(binding) => {
                self.close_summary(cx);
                if from_summary || self.is_bot(&self.current) {
                    self.go_to(crate::front::Front::Chat(binding.target), 1., 0., cx);
                } else {
                    self.apply_panel_op(&crate::front::Front::Chat(owner), super::Change::Select(binding.relation), cx);
                }
            }
            Err(reason) => { self.sidebar.notice = Some((Some(owner),reason.words().into())); cx.notify(); }
        }
    }
    pub(crate) fn delegations_paused(&self) -> bool {
        self.pending_chat().is_some() || self.switch.is_some() || self.pano_showing()
    }

    fn delegation_visit(&self) -> Option<Visit> {
        if self.delegations_paused() { return None; }
        let owner = self.current.chat()?;
        let remote = match owner.computer() {
            Computer::Here => {
                let state = &self.model.as_ref()?.state;
                if !self.helper.is_up() || !state.is_bootstrapped() || state.conversation(owner.id()).is_none() { return None; }
                None
            }
            Computer::Paired(pin) => {
                let live = self.computers.live.get(pin)?;
                let entry = self.paired_entry(pin)?;
                if !live.helper.is_up() || !self.computer_reachable_now(pin) || !entry.rows.iter().any(|c| c.id == owner.id()) { return None; }
                Some((self.broker.as_ref()?.attachment()?, crate::paired::readable(entry)?, live.start))
            }
        };
        Some(Visit { owner: owner.clone(), remote })
    }

    fn tell_delegation_watch(&self, home: &Computer, owner: Option<&str>, watch: u64) {
        let helper = match home {
            Computer::Here => Some(&self.helper),
            Computer::Paired(pin) => self.computers.live.get(pin).map(|live| &live.helper),
        };
        if let Some(helper) = helper.filter(|h| h.is_up()) {
            helper.send(&crate::protocol::ToHelper::DelegationObserve { owner: owner.map(str::to_owned), watch });
        }
    }

    pub(crate) fn observe_delegations(&mut self) {
        let visit = self.delegation_visit();
        if self.computers.jobs.visit == visit { return; }
        let previous = self.computers.jobs.visit.as_ref().map(|v| v.owner.computer().clone());
        self.computers.jobs.change(visit.clone());
        let watch = self.computers.jobs.number;
        if let Some(home) = previous.filter(|home| visit.as_ref().is_none_or(|v| v.owner.computer() != home)) {
            self.tell_delegation_watch(&home, None, watch);
        }
        if let Some(v) = visit {
            self.tell_delegation_watch(v.owner.computer(), Some(v.owner.id()), watch);
        }
    }

    pub(crate) fn lost_local_delegations(&mut self) {
        if self.computers.jobs.visit.as_ref().is_some_and(|v| v.owner.computer().is_here()) {
            self.computers.jobs.change(None);
        }
    }

    pub(crate) fn delegation_rows(&mut self, key: ChatKey, watch: u64, revision: u64, rows: &[Value], cx: &mut gpui::Context<Self>) {
        let Some(visit) = self.delegation_visit().filter(|v| v.owner == key) else { return };
        if !self.computers.jobs.replace(&visit, watch, revision, rows) { return; }
        if let Some(rows) = self.computers.jobs.rows(&key) && let Some(saved) = self.sidebar.computers.panel(&key) {
            let removed = |kind: &super::Kind| matches!(kind, super::Kind::Job(id) if !rows.iter().any(|r| r.id == *id));
            if saved.tabs.iter().any(&removed) {
                let kept = saved.with_browsers(self.browser_rows(&key)).without(removed);
                self.leave_remote_target();
                self.present(crate::computers_view::Present::Panel(key, kept), cx);
            }
        }
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../../../../packages/contracts/src/fixtures/computer-jobs/window.json")).unwrap()
    }

    #[test]
    fn the_job_tab_is_native_on_either_computer_and_the_bot_has_its_own_page() {
        let fixture = fixture();
        for expected in fixture["tabs"].as_array().unwrap() {
            let owner = ChatKey::parse(expected["owner"].as_str().unwrap()).unwrap();
            let kind = super::super::Kind::parse(expected["key"].as_str().unwrap()).unwrap();
            let name = expected["name"].as_str().unwrap();
            assert_eq!(kind.name(&owner).as_deref(), Some(name));
            let (tab, None) = super::super::parse(name).unwrap() else { panic!("not a native name") };
            assert_eq!((&tab.owner, &tab.kind), (&owner, &kind));
            let query = super::super::page_query(name).map(|(_, query)| serde_json::to_value(query).unwrap());
            assert_eq!(query.unwrap_or(Value::Null), expected["query"]);
            assert_eq!(super::super::is_page(name), !expected["query"].is_null());
        }
        for bad in fixture["invalidNames"].as_array().unwrap() {
            assert!(super::super::parse(bad.as_str().unwrap()).is_none());
        }
    }

    #[test]
    fn local_job_tabs_round_trip_in_the_windows_panels_with_no_workspace_tab() {
        use crate::computers_view::{ComputersView, Present};
        use super::super::{Kind, RemotePanel};
        let owner = ChatKey::here("same").unwrap();
        let job = Kind::parse("job/fixture-id").unwrap();
        let mut panel = RemotePanel { open: true, full: true, width: 640., active: Some(job.clone()), tabs: vec![job], ..Default::default() };
        let mut view = ComputersView::default();
        assert!(view.apply(&Present::Panel(owner.clone(), panel.clone())));
        let file = view.written(&[]);
        assert_eq!(file["panels"][0][0], "same");
        assert_eq!(file["panels"][0][1]["tabs"], json!(["job/fixture-id"]));
        assert_eq!(file["panels"][0][1]["full"], false);
        let mut read = ComputersView::read(&file);
        assert_eq!(read.panel(&owner), view.panel(&owner));
        panel.tabs.push(Kind::Media);
        assert!(!read.apply(&Present::Panel(owner.clone(), panel)));
        assert!(read.apply(&Present::Panel(owner.clone(), RemotePanel::default())));
        assert!(read.panel(&owner).is_none());
    }

    #[test]
    fn the_executor_attests_the_registry_in_both_directions_with_colliding_ids() {
        let fixture = fixture();
        let local = Pin::new(fixture["localPin"].as_str().unwrap()).unwrap();
        for direction in fixture["directions"].as_array().unwrap() {
            let address = |v: &Value| ChatAddress::new(v["computerPin"].as_str().unwrap(), v["chatId"].as_str().unwrap()).unwrap();
            let asker = &direction["asker"];
            let job = &direction["job"];
            let owner = address(asker).in_window(Some(&local)).unwrap();
            let target = address(job).in_window(Some(&local)).unwrap();
            let id = &direction["delegationId"];
            let row = Row::read(&json!({"targetPin":job["computerPin"],"jobChatId":job["chatId"],"targetName":"Changed", "delegationId":id})).unwrap();
            for case in fixture["originChecks"].as_array().unwrap() {
                let change = &case["change"];
                // The fixture changes a specific *side*, even when their geographic roles reverse.
                let other_pin = |key: &str, good: &Value, wrong: &Value| if change.get(key).is_some() { wrong.clone() } else { good.clone() };
                let mut origin = json!({
                    "askingPin":other_pin("askingPin", &asker["computerPin"], &job["computerPin"]),
                    "askingChatId":change.get("askingChatId").unwrap_or(&asker["chatId"]),
                    "delegationId":change.get("delegationId").unwrap_or(id),
                    "askingName":"Historical name", "askingTitle":"Historical title", "at":1
                });
                if change.get("origin") == Some(&Value::Null) { origin = Value::Null; }
                let chat: Conversation = serde_json::from_value(json!({
                    "id":change.get("readChat").unwrap_or(&job["chatId"]),"cwd":"","title":"Job","provider":"demo",
                    "state":"idle","updatedAt":0,"jobOrigin":origin,
                })).unwrap();
                let computer = if change.get("readOn").is_some() { owner.computer() } else { target.computer() };
                let binding = prove(&owner, &row, Some(&local), 3, |_| Ok((computer.clone(), &chat)));
                assert_eq!(binding.is_ok(), case["canOpen"].as_bool().unwrap(), "{}", case["about"]);
                if let Ok(binding) = binding { assert_eq!((&binding.owner,&binding.target,binding.exposure), (&owner,&target,3)); }
                assert_eq!(prove(&owner, &row, None, 3, |_| panic!("no local identity")), Err(Refusal::Pending));
            }
        }
    }

    #[test]
    fn summary_splits_jobs_by_plan_even_on_the_same_computer_and_drops_old_visits() {
        let owner = ChatKey::here("same").unwrap();
        let visit = Visit { owner: owner.clone(), remote: None };
        let mut watch = Watch::default();
        watch.change(Some(visit.clone()));
        let row = json!({"delegationId":"independent-1", "targetPin":"K".repeat(43), "targetName":"Mac mini", "jobTitle":"Audit", "phase":"done"});
        let mut planned = row.clone();
        planned["delegationId"] = "orchestra-1".into();
        planned["orchestraKey"] = "review".into();
        assert!(watch.replace(&visit, 1, 1, &[row, planned]));
        assert_eq!(watch.summary(&owner), Summary {
            planned: 1,
            independent: vec![Assignment { id: "independent-1".into(), label: "Audit · Mac mini".into(), state: "Finito" }],
        });
        let shown = watch.summary(&owner);
        watch.change(None);
        assert_eq!(watch.summary(&owner), Summary::default());
        assert_eq!(watch.card_summary(&owner, true, &shown), shown);
        assert_eq!(watch.card_summary(&owner, false, &shown), Summary::default());
        watch.change(Some(visit.clone()));
        assert_eq!(watch.card_summary(&owner, false, &shown), shown);
        assert!(watch.rows(&owner).is_none());
        assert!(watch.replace(&visit, watch.number, 2, &[]));
        assert_eq!(watch.card_summary(&owner, false, &shown), Summary::default());
    }

    #[test]
    fn parking_a_job_keeps_both_tiles_and_restores_the_workspace_selection() {
        use super::super::{Kind, RemotePanel};
        use crate::model::Panel;
        let owner = ChatKey::here("same").unwrap();
        let job = Kind::parse("job/fixture-id").unwrap();
        let name = job.name(&owner).unwrap();
        let mut jobs = RemotePanel { open: true, active: Some(job.clone()), tabs: vec![job], ..Default::default() };
        let mut local = Panel::default();
        local.open = true;
        local.full = true;
        local.active = Some("list".into());
        local.swapped = true;
        local.width = 515.;
        local.tabs.push(serde_json::from_value(json!({"id":"list","type":"agents","owner":"same","title":"Subagenti"})).unwrap());
        let side = local.clone().with_jobs(Panel::remote_view(&owner, &jobs));
        assert!(!side.full && side.open && side.swapped);
        assert_eq!(side.width, 515.);
        assert_eq!(side.active.as_deref(), Some(name.as_str()));
        jobs.change(super::super::Change::Fold);
        let list = local.with_jobs(Panel::remote_view(&owner, &jobs));
        assert!(list.full && list.open);
        assert_eq!(list.active.as_deref(), Some("list"));
        for panel in [side, list] {
            assert_eq!(panel.tabs.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["list", name.as_str()]);
        }
    }

    #[test]
    fn the_register_rejects_late_visits_other_computers_and_ambiguous_rows() {
        let local = ChatKey::here("same").unwrap();
        let other = ChatKey::new(Computer::Paired(Pin::new(&"K".repeat(43)).unwrap()), "same").unwrap();
        let a = Visit { owner: local.clone(), remote: None };
        let b = Visit { owner: other.clone(), remote: None };
        let rows: Value = serde_json::from_str(include_str!("../../../../packages/contracts/src/fixtures/delegation.json")).unwrap();
        let row = rows["rows"][1].clone();
        let id = DelegationId::new(row["delegationId"].as_str().unwrap()).unwrap();
        let mut watch = Watch::default();
        watch.change(Some(a.clone()));
        assert!(watch.replace(&a, 1, 1, std::slice::from_ref(&row)));
        assert_eq!(watch.rows(&local).unwrap().len(), 1);
        assert!(!watch.replace(&a, 1, 0, &[]));
        assert!(!watch.replace(&b, 1, 2, &[]));
        watch.change(Some(b));
        assert_eq!(watch.tab_label(&local, &id), Some(format!("Affidato a {}", row["targetName"].as_str().unwrap()).as_str()));
        assert_eq!(watch.tab_label(&other, &id), None);
        assert!(watch.rows(&local).is_none());
        watch.change(Some(a.clone()));
        assert!(watch.rows(&local).is_none());
        assert!(!watch.replace(&a, 1, 3, &[]));
        assert!(watch.replace(&a, 3, 0, &[row.clone(),row.clone()]));
        assert!(watch.rows(&local).is_none());
        assert!(watch.replace(&a, 3, 0, &[row]));
        assert!(watch.replace(&a, 3, 1, &[]));
        assert_eq!(watch.rows(&local).unwrap().len(), 0);
        assert_eq!(watch.tab_label(&local, &id), None);
        assert!(watch.rows(&other).is_none());
    }
}
