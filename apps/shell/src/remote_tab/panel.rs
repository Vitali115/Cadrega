//! The target a frame exposed, and how this window enters and leaves its view.
use super::{Change, Kind};

#[derive(Clone, Copy, PartialEq, Eq)]
enum PanelFrame { Covered, Arriving, Home }

#[derive(Default)]
pub(crate) struct PanelVisibility {
    previous: Option<PanelFrame>,
    // (page exposure at home, folded bar exposure during the crossing). A further
    // change of front, panel or helper expires the pair through the page exposure.
    landing: Option<(u64, u64)>,
}

impl PanelVisibility {
    pub(crate) fn observe(&mut self, exposure: &mut u64, uncovered: bool, switching: bool) {
        use PanelFrame::*;
        let frame = if !uncovered { Covered } else if switching { Arriving } else { Home };
        let Some(previous) = self.previous.replace(frame) else { return };
        if (previous == Home) == (frame == Home) { return; }
        let drawn = *exposure;
        *exposure = drawn.wrapping_add(1);
        self.landing = (previous == Arriving && frame == Home).then_some((*exposure, drawn));
    }

    fn target_exposure(&self, exposure: u64, panel_open: bool) -> u64 {
        match self.landing {
            Some((home, drawn)) if !panel_open && home == exposure => drawn,
            _ => exposure,
        }
    }
}

/// What a frame exposed. A TAB and the PAGE that draws it are two names: every Subagenti tab of a
/// chat has its own (`Kind::name`, what its controls are named for and what a press on it selects
/// or closes) and is drawn by the chat's one Subagenti page (`Kind::surface_name`, what is opened,
/// placed, ready and pressed). For every other kind the two are the same.
#[derive(Clone, PartialEq)]
pub(crate) struct Target {
    /// The tab; the chat's panel itself (`panel_name`) while no tab is in front.
    pub tab: String,
    /// The page that draws it. Not a page's name for a child chat, nor with no tab in front.
    pub page: String,
    life: Option<u64>,
    exposure: u64,
    browser: Option<super::browser::Aim>,
}

impl Target {
    /// AppKit queues a control identifier. Include the drawn lifetime in that identifier
    /// so a queued AXPress cannot find a replacement control after A → B → A. Named for the
    /// tab: two Subagenti tabs on one page are two controls.
    pub(crate) fn control_id(&self, control: &str) -> String {
        self.browser.as_ref().map_or_else(|| format!("{control}:{}#{}:{}", self.tab, self.life.unwrap_or(0), self.exposure), |aim| aim.control_id(control))
    }

    pub(crate) fn is_page(&self, page: &str, generation: u64) -> bool {
        self.page == page && self.life == Some(generation)
    }

    fn receives(&self, hit: Option<&str>, current: Option<&Target>) -> bool {
        hit == Some(&self.page) && current == Some(self)
    }
}

/// The same footprint remains on screen while the native placeholder is showing.
pub(crate) struct Drawn {
    place: crate::surfaces::Place,
    accepts: Option<Target>,
}

/// None means that the point is covered by a Media view which cannot take input.
/// An ordinary hit remains distinct even when there is no page at that point.
#[derive(PartialEq)]
pub(crate) enum Contact { Ordinary, Remote(Target) }

impl Drawn {
    fn permits(frame: &[Self], x: f32, y: f32, hit: Option<&str>, current: Option<&Target>) -> bool {
        let mut under = frame.iter().filter(|area| area.place.contains(x, y));
        match under.next() {
            None => !hit.is_some_and(|id| id.starts_with(super::PREFIX) && !super::is_bot_page(id)),
            Some(area) => under.next().is_none() && area.accepts.as_ref().is_some_and(|target| target.receives(hit, current)),
        }
    }
}

impl crate::shell::Shell {
    /// A subagent's name as its chat's timeline in this window lists it (the reader's own
    /// executions, the same list `remote_open` checks a lane against): None while that chat is
    /// not read here, or for a lane it does not list (a subagent of a chat it started).
    pub(crate) fn remote_agent_name(&self, owner: &crate::front::ChatKey, lane: &str, cx: &gpui::App) -> Option<String> {
        let (timeline, chat) = self.timeline_of(owner)?;
        timeline.read(cx).agent_name(chat, lane)
    }

    /// The names of the subagents whose tabs the chat in front has, read once a frame where
    /// the app is at hand: what its strip, the Panoramica and a screen reader title those tabs
    /// with (`remote_tab_title`, shell.rs `panel_of`). A name follows its subagent's as it
    /// settles, and stays the last one read while its chat is not read here.
    pub(crate) fn note_agent_names(&mut self, cx: &gpui::App) {
        let Some(key) = self.remote_owner(&self.current).cloned() else { return };
        let read: Vec<(String, String)> = self.window_panel(&key).tabs.iter()
            .filter_map(|tab| Some((tab.name(&key)?, self.remote_agent_name(&key, tab.lane()?, cx)?)))
            .collect();
        if read.is_empty() { return; }
        // Tabs come and go for as long as the window runs: what is kept of them stays small.
        if self.computers.agent_names.len() > 512 { self.computers.agent_names.clear(); }
        for (tab, name) in read {
            if self.computers.agent_names.get(&tab) != Some(&name) { self.computers.agent_names.insert(tab, name); }
        }
    }

    pub(crate) fn remote_tab_title(&self, tab: &super::RemoteTab) -> String {
        if let Kind::Job(id) = &tab.kind && let Some(label) = self.computers.jobs.tab_label(&tab.owner, id) {
            return label.into();
        }
        // A subagent's tab is named after its subagent; until that is read, or for the list: «Subagenti».
        if tab.kind.lane().is_some() && let Some(name) = tab.kind.name(&tab.owner).and_then(|name| self.computers.agent_names.get(&name)) {
            return name.clone();
        }
        if let Kind::Child(child) = &tab.kind && let Some(entry) = tab.owner.computer().pin().and_then(|pin| self.paired_entry(pin))
            && let Some(row) = entry.rows.iter().find(|row| row.id == *child) {
            return row.title.clone();
        }
        if let Kind::Browser(id) = &tab.kind && let Some(row) = self.browser_rows(&tab.owner).iter().find(|r| r.id == *id) {
            return row.label().into();
        }
        tab.kind.title().into()
    }

    pub(crate) fn remote_words(&self, front: &crate::front::Front, page: &str) -> String {
        if let Some((tab, _)) = super::parse(page) && let Kind::Job(id) = tab.kind {
            return self.job_binding(&tab.owner, &id).err().map_or_else(|| cadrega_i18n::t("shell.panel.delegatedJob").into(), |e| e.words().into());
        }
        let Some(key) = front.chat().filter(|key| self.paired_row(key).is_some()) else { return cadrega_i18n::t("shell.remote.thisChatIsNoLonger").into() };
        let computer = front.paired().and_then(|p| self.paired_entry(p)).map(|e| e.name.as_str()).unwrap_or("Computer");
        let kind = super::parse(page).map(|(tab,_)| tab.kind).unwrap_or(Kind::Media);
        // What its Computer answered is said of the page, whichever of its tabs is asked about.
        let opened = super::surface_of(page);
        let refusal = self.remote_refusal(key,opened.as_deref().unwrap_or(page));
        if kind != Kind::Media {
            return match refusal {
                Some("remote-tab:gone") => cadrega_i18n::tf("shell.remote.thisChatNoLongerExists", &[("computer", &(computer).to_string())]),
                Some("remote-tab:unreachable") => cadrega_i18n::tf("shell.remote.isUnavailableRightNow", &[("computer", &(computer).to_string())]),
                Some(_) => cadrega_i18n::tf("shell.remote.cantOpenOn", &[("value", &(kind.title()).to_string()), ("computer", &(computer).to_string())]),
                None if kind.bot_page() && !front.paired().is_some_and(|p| self.computer_reachable_now(p)) => cadrega_i18n::tf("shell.remote.isUnavailableRightNow", &[("computer", &(computer).to_string())]),
                None => cadrega_i18n::tf("shell.remote.openingOn", &[("value", &(kind.title()).to_string()), ("computer", &(computer).to_string())]),
            };
        }
        match refusal {
            Some("media-view:chat") => cadrega_i18n::tf("shell.remote.thisChatNoLongerExists", &[("computer", &(computer).to_string())]),
            Some("media-view:unreachable") => cadrega_i18n::tf("shell.remote.isUnavailableRightNowMedia", &[("computer", &(computer).to_string())]),
            Some(_) => cadrega_i18n::tf("shell.remote.cantOpenThisChatsMedia", &[("computer", &(computer).to_string())]),
            None if !self.may_come_in(front) => cadrega_i18n::tf("shell.remote.isUnavailableRightNowMedia", &[("computer", &(computer).to_string())]),
            None => cadrega_i18n::tf("shell.remote.openingMediaOn", &[("computer", &(computer).to_string())]),
        }
    }

    pub(crate) fn remote_target(&self, front: &crate::front::Front) -> Option<Target> {
        let key = self.native_panel_owner(front)?;
        let layout = self.window_panel(key);
        // With no tab in front (a panel with none, or the chat over a full panel) the target is the
        // chat's panel itself: its header's controls are drawn and pressed, and no tab is made up.
        let (tab, page) = match layout.selected() {
            Some(kind) => (kind.name(key)?, kind.surface_name(key)?),
            None => { let panel = super::panel_name(key)?; (panel.clone(), panel) }
        };
        let exposure = self.computers.panel_visibility.target_exposure(self.computers.panel_exposure, layout.open);
        let browser = layout.open.then(|| self.browser_aim(front, &page)).flatten();
        Some(Target { browser, life: self.surfaces.generation(&page), tab, page, exposure })
    }

    /// The target of one tab of the strip, by the TAB's name.
    pub(crate) fn tab_target(&self, front:&crate::front::Front, name:&str) -> Option<Target> {
        let tab = super::RemoteTab::for_owner(front,name)?;
        let owner = if matches!(tab.kind, Kind::Job(_)) && front.here_chat().is_some() {
            front.chat()?
        } else { self.native_panel_owner(front)? };
        if !self.window_panel(owner).tabs.contains(&tab.kind) { return None; }
        let page = tab.surface_name()?;
        Some(Target {tab:name.to_string(),life:self.surfaces.generation(&page),exposure:self.computers.panel_exposure, browser:self.browser_aim(front,name), page})
    }

    pub(crate) fn remote_shown(&self) -> Option<Target> {
        if self.pano_showing() { return None; }
        self.remote_exposed()
    }

    fn remote_exposed(&self) -> Option<Target> {
        self.selected_remote_tab(&self.current)?;
        if self.modal() { return None; }
        let target = self.remote_target(&self.current)?;
        let placed = self.surfaces.placed(&target.page)?;
        (placed.opacity >= crate::pano::POINTER_OPACITY && self.surfaces.is_ready(&target.page)).then_some(target)
    }

    fn selected_remote_tab(&self, front: &crate::front::Front) -> Option<super::RemotePanel> {
        self.remote_owner(front).map(|key| self.window_panel(key))
            .filter(|layout| layout.shown())
    }

    pub(crate) fn remote_tab_covers(&self, front: &crate::front::Front) -> bool {
        self.selected_remote_tab(front).is_some_and(|layout| layout.full)
    }

    pub(crate) fn settle_remote_keyboard(&mut self, front: &crate::front::Front) {
        let lost_choice = self.keyboard.chose_remote_tab() && self.selected_remote_tab(front).is_none();
        let lost_press = self.keyboard.remote_pressed().is_some_and(|(page, life)| {
            self.remote_shown().is_none_or(|target| !target.is_page(page, life))
        });
        if front != &self.current || lost_choice || lost_press {
            self.keyboard.forget_remote_tab();
        }
    }

    pub(crate) fn drawn_remote_tabs(&self, homes: &[(crate::front::Front, crate::layout::Regions, crate::model::Panel, f32, f32)]) -> Vec<Drawn> {
        // Only the already open tab under its miniature takes a mouse's line wheel,
        // as on a local tab. The Panoramica itself takes the trackpad and the click.
        if self.pano_showing() {
            return self.remote_target(&self.current).filter(|target| !super::is_browser(&target.page)).and_then(|target| {
                if self.front_tab().as_deref() != Some(&target.tab) { return None; }
                let place = self.surfaces.placed(&target.page)?;
                Some(Drawn { place, accepts: Some(target) })
            }).into_iter().collect();
        }
        homes.iter().filter_map(|(front, regions, panel, dx, opacity)| {
            let body = regions.body.filter(|_| panel.open && *opacity > 0.)?;
            let target = self.remote_target(front)?;
            if !super::is_page(&target.page) || panel.active.as_deref() != Some(&target.tab) { return None; }
            let place = self.surfaces.placed(&target.page)
                .unwrap_or_else(|| crate::surfaces::Place::at_home(body.x + dx, body.y, body.w, body.h));
            let visible = *opacity >= crate::pano::POINTER_OPACITY && self.surfaces.is_ready(&target.page);
            Some(Drawn { place, accepts: visible.then_some(target) })
        }).collect()
    }

    fn remote_contact(&self, frame: &[Drawn], x: f32, y: f32, hit: Option<&str>) -> Option<Contact> {
        if let Some(page) = hit.filter(|s| s.starts_with(super::ACTIVITY_PREFIX)) {
            return self.activity_contact(page,x,y).then_some(Contact::Ordinary);
        }
        let media_hit = hit.is_some_and(|id| id.starts_with(super::PREFIX) && !super::is_bot_page(id));
        if frame.is_empty() && !media_hit { return Some(Contact::Ordinary); }
        let current = if media_hit { self.remote_exposed() } else { None };
        Drawn::permits(frame, x, y, hit, current.as_ref()).then(|| current.map_or(Contact::Ordinary, Contact::Remote))
    }

    pub(crate) fn remote_press_matches(&self, workspace: bool, point: gpui::Point<gpui::Pixels>, hit: Option<&str>) -> bool {
        let frame = if workspace && !self.pano_showing() { &self.computers.remote_frame[..] } else { &[] };
        self.remote_contact(frame, point.x.into(), point.y.into(), hit).is_some()
    }

    pub(crate) fn remote_at(&self, x: f32, y: f32) -> Option<Contact> {
        // A local tab's wheel follows its own hit test, including under its miniature.
        if self.current.local().is_some() { return Some(Contact::Ordinary); }
        let hit = self.surface_at(x, y);
        let frame = if self.modal() { &[][..] } else { &self.computers.remote_frame[..] };
        self.remote_contact(frame, x, y, hit.as_deref())
    }

    pub(crate) fn selected_child(&self, owner: &crate::front::Front) -> Option<crate::front::ChatKey> {
        Some(self.side_binding(owner)?.target)
    }

    // Only the list belonging to the current panel can open an Orchestra job.
    // The title, a pinned tab from another owner and a lane's page cannot.
    pub(crate) fn orchestra_list_page(&self, page: &str) -> bool {
        let front = &self.current;
        let Some(key) = front.chat() else { return false };
        if let Some(owner) = key.here_id() {
            let Some(id) = page.strip_prefix("tab:") else { return false };
            let Some(doc) = self.model.as_ref().and_then(|model| model.workspace.as_ref()) else { return false };
            if !doc.tabs.iter().any(|t| t.id == id && t.owner.as_deref() == Some(owner)
                && t.kind == cadrega_core_client::TabKind::Agents && t.agents.is_none()) { return false; }
            return self.front_tab().as_deref() == Some(id);
        }
        let panel = self.window_panel(key);
        panel.shown() && panel.selected() == Some(&Kind::Agents(None))
            && Kind::Agents(None).surface_name(key).as_deref() == Some(page)
    }

    pub(crate) fn remote_panel_context(&self, page: &str) -> serde_json::Value {
        if self.pano_showing() || self.modal() || self.switch.is_some() || self.pending_chat().is_some() { return serde_json::Value::Null; }
        if let Some(owner) = self.current.chat().filter(|_| self.is_bot(&self.current) && page == crate::bot::panel_page(&self.current)) {
            if !self.bot_open() || !self.surfaces.is_ready(page) || !self.surfaces.placed(page).is_some_and(|p| p.opacity > 0.) {
                return serde_json::Value::Null;
            }
            return serde_json::json!({"owner":owner.id(),"exposure":self.computers.panel_exposure + 1,"executionId":null});
        }
        if let Some(owner) = self.current.here_chat() {
            let exposed = match page {
                crate::column::COMPOSER => self.column_native(&self.current) && self.panel_of(&self.current).place_for(&self.current) == crate::model::ChatPlace::Column,
                crate::panel::activity::ACTIVITY => self.panel.summary.is_open() && self.summary_page() == page,
                _ => self.orchestra_list_page(page),
            };
            return if exposed { serde_json::json!({"owner":owner,"exposure":self.computers.panel_exposure + 1,"executionId":null}) } else { serde_json::Value::Null };
        }
        let Some(owner) = self.remote_owner(&self.current) else { return serde_json::Value::Null };
        let panel = self.window_panel(owner);
        let exec = if page == crate::computer_helpers::page_of(owner.computer().pin().unwrap()) {
            if self.remote_tab_covers(&self.current) && self.selected_child(&self.current).is_none() { return serde_json::Value::Null; }
            None
        } else if self.panel.summary.is_open() && super::activity_owner(page).as_ref() == Some(owner) {
            None
        } else {
            // The page of the tab in front, whichever of the tabs it draws that is: the Subagenti
            // page learns here which lane is in front, and every change of tab is a new exposure.
            if super::RemoteTab::for_owner(&self.current, page).is_none() || !super::is_page(page) { return serde_json::Value::Null; }
            let Some(selected) = panel.selected().filter(|_| panel.shown()) else { return serde_json::Value::Null };
            if selected.surface_name(owner).as_deref() != Some(page) { return serde_json::Value::Null; }
            selected.lane().map(str::to_string)
        };
        serde_json::json!({"owner":owner.id(),"exposure":self.computers.panel_exposure + 1,"executionId":exec})
    }

    pub(crate) fn stale_panel_request(&mut self, cx:&mut gpui::Context<Self>) {
        self.sidebar.notice = Some((None, cadrega_i18n::t("shell.remote.thePanelChangedReopenThe").into()));
        cx.notify();
    }

    pub(crate) fn remote_panel_request(&mut self, page: &str, owner: &str, exposure: u64, source: Option<&str>, op: crate::protocol::RemoteOpen, cx: &mut gpui::Context<Self>) {
        let job = matches!(op, crate::protocol::RemoteOpen::Job { .. });
        if self.current.local().is_some() && !job { return self.stale_panel_request(cx); }
        let context = self.remote_panel_context(page);
        let composer = crate::column::is_composer_page(page);
        let child = self.selected_child(&self.current);
        let bot_panel = self.is_bot(&self.current) && page == crate::bot::panel_page(&self.current);
        let source_ok = if bot_panel {
            job && source.is_none_or(|from| from == owner)
        } else if job {
            let from_list = self.orchestra_list_page(page) && self.current.chat().is_some_and(|key| {
                let crate::protocol::RemoteOpen::Job { delegation_id } = &op else { return false };
                self.computers.jobs.planned(key, delegation_id)
            });
            source.is_none_or(|band| band == owner) && (composer || page == self.summary_page() || from_list)
        } else {
            !composer || source.is_some_and(|band| band == owner || child.as_ref().is_some_and(|k| k.id() == band))
        };
        if context["owner"].as_str() != Some(owner) || context["exposure"].as_u64() != Some(exposure)
            || !source_ok || !self.surfaces.is_ready(page) || self.surfaces.placed(page).is_none() {
            return self.stale_panel_request(cx);
        }
        if let crate::protocol::RemoteOpen::Job { delegation_id } = op {
            self.request_job(&delegation_id, page == self.summary_page(), cx);
        } else if let crate::protocol::RemoteOpen::Browser { id, request_id } = op {
            if (!composer && super::activity_owner(page).is_none()) || id.is_empty() || id.len() > 200 || request_id.is_empty() || request_id.len() > 200 {
                return self.stale_panel_request(cx);
            }
            let Some(key) = self.current.chat().cloned() else {return};
            let Some(generation) = self.surfaces.generation(page) else {return};
            if self.computers.browser.open.as_ref().is_some_and(|o| o.request_id == request_id && o.from == page && o.generation == generation && o.exposure == exposure) {return;}
            let conversation = if composer { source.unwrap_or(owner) } else { owner };
            self.computers.browser.open = Some(super::browser::Open {
                owner:key, from:page.into(), generation, exposure, conversation:conversation.into(), page_id:id, request_id,
            });
            self.finish_browser_open(cx);
        } else {
            self.remote_open(source,op,cx);
        }
    }

    pub(crate) fn remote_open(&mut self, source:Option<&str>, op:crate::protocol::RemoteOpen,cx:&mut gpui::Context<Self>) {
        let Some(owner) = self.remote_owner(&self.current).map(|k| k.id()) else { return };
        let change = match op {
            crate::protocol::RemoteOpen::Job { delegation_id } => {
                if source.is_some_and(|id| id != owner) { return self.stale_panel_request(cx); }
                return self.request_job(&delegation_id, false, cx);
            }
            crate::protocol::RemoteOpen::Browser { .. } => return,
            crate::protocol::RemoteOpen::Child { child } => {
                if !self.current.paired().and_then(|pin| self.paired_entry(pin)).is_some_and(|e| super::descendant(&e.rows, owner, &child)) {
                    return self.stale_panel_request(cx);
                }
                Change::Select(Kind::Child(child))
            }
            crate::protocol::RemoteOpen::Agents { execution_id } => {
                let Some(tab) = self.remote_agents_tab(source, execution_id, cx) else { return self.stale_panel_request(cx) };
                Change::Select(tab)
            }
        };
        self.close_summary(cx);
        self.apply_panel_op(&self.current.clone(), change, cx);
    }

    /// The Subagenti tab a request opens on the chat in front, or brings forward if it is there:
    /// the list's for no lane; for a lane a tab of its own, named by it (three subagents pressed
    /// are three tabs, one pressed again is the tab it has). A row pressed in a child chat's band
    /// (`source`) is that chat's lane, `<child>@<execution>`. None for a lane no tab's name can
    /// carry (`valid_lane`) or that is not this chat's: its timeline must list the subagent, a
    /// child's must be of a chat it started. A background process the chat lists is not opened
    /// on another Computer (its output is read there): its press brings the list forward, where
    /// it is listed, and no tab is named after it.
    pub(crate) fn remote_agents_tab(&self, source: Option<&str>, execution_id: Option<String>, cx: &gpui::App) -> Option<Kind> {
        let owner = self.remote_owner(&self.current)?.id();
        let Some(id) = execution_id else { return Some(Kind::Agents(None)) };
        let lane = match source.filter(|s| *s != owner && !id.contains('@')) {
            Some(child) => format!("{child}@{id}"),
            None => id,
        };
        let tab = Kind::agent(&lane)?;
        match lane.split_once('@') {
            Some((child,_)) => self.current.paired().and_then(|pin| self.paired_entry(pin))
                .is_some_and(|e| super::descendant(&e.rows,owner,child)).then_some(tab),
            None => {
                let (timeline, chat) = self.current.chat().and_then(|k| self.timeline_of(k))?;
                let listed = timeline.read(cx);
                if !listed.lists_agent(chat,&lane) { return None; }
                Some(if listed.lists_process(chat,&lane) { Kind::Agents(None) } else { tab })
            }
        }
    }

    pub(crate) fn remote_strip_tab(&mut self, drawn:&Target, cx:&mut gpui::Context<Self>) {
        if !self.pano_showing() && !self.modal() && self.tab_target(&self.current,&drawn.tab).as_ref()==Some(drawn) {
            self.apply_panel_op(&self.current.clone(),Change::SelectId(drawn.tab.clone()),cx);
        }
    }

    pub(crate) fn bring_job_front(&mut self, drawn: &Target, cx: &mut gpui::Context<Self>) {
        if self.pano_showing() || self.modal() || self.pending_chat().is_some() || self.switch.is_some()
            || self.tab_target(&self.current, &drawn.tab).as_ref() != Some(drawn) { return; }
        let Some(tab) = super::RemoteTab::for_owner(&self.current,&drawn.tab) else { return };
        let Kind::Job(id) = tab.kind else { return };
        match self.job_binding(&tab.owner,&id) {
            Ok(binding) => self.go_to(crate::front::Front::Chat(binding.target),1.,0.,cx),
            Err(why) => { self.sidebar.notice = Some((Some(tab.owner),why.words().into())); cx.notify(); }
        }
    }

    /// A press on one of the panel's controls (panel/controls.rs), whoever owns the panel: a
    /// Computer panel's while the tab it was drawn for is still the one shown (`target`), this
    /// Mac's chat's while it is still in front. "+" opens what may be opened: on a Computer its
    /// chooser, here a new tab without a jobs menu; everything else goes through
    /// the one door, `apply_panel_op`.
    pub(crate) fn panel_press(&mut self, front: &crate::front::Front, target: Option<&Target>, change: Change, _anchor: &str, window: &mut gpui::Window, cx: &mut gpui::Context<Self>) {
        // A pin pressed where the card floats (a narrow column) opens or closes it over the
        // messages, as over a tab at full view; the pin itself waits for a wider column.
        let change = self.summary_change(front, change);
        if let Some(expected) = target { return self.remote_control(expected, change, window, cx); }
        if &self.current != front { return; }
        match change {
            Change::Choose => {
                if self.panel_of(front).open { self.new_tab(cx); } else { self.show_tabs(Some("new"), cx); }
            }
            Change::SelectId(tab) => self.select_tab(&tab, cx),
            Change::Chat => self.select_tab(crate::model::CHAT_TAB, cx),
            change => self.apply_panel_op(front, change, cx),
        }
    }

    pub(crate) fn remote_control(&mut self, expected: &Target, change: Change, window: &mut gpui::Window, cx: &mut gpui::Context<Self>) {
        if !self.pano_is_open() && self.overlay.is_none() && self.settings.is_none()
            && self.remote_target(&self.current).as_ref() == Some(expected) {
            if change == Change::Choose {
                if self.current.local().is_some() {
                    self.new_tab(cx);
                    return;
                }
                return self.open_remote_chooser("panel-add", false, window, cx);
            }
            let front = self.current.clone();
            let change = self.summary_change(&front, change);
            self.apply_panel_op(&front, change, cx);
        }
    }

    /// ⇧⌘B and ⇧⌘F on a paired chat whose panel has no tab: there is nothing to show beside the
    /// chat or over it, and no tab is made up for it. What may be opened is offered, as its
    /// header's "+" does (a local chat's panel opens on a new tab there). Whether it was that case.
    pub(crate) fn remote_offer_tab(&mut self, front: &crate::front::Front, window: &mut gpui::Window, cx: &mut gpui::Context<Self>) -> bool {
        let Some(key) = self.remote_owner(front) else { return false };
        if !self.window_panel(key).tabs.is_empty() { return false; }
        if front == &self.current && !self.pano_is_open() && self.overlay.is_none() && self.settings.is_none() {
            self.open_remote_chooser("panel-add", false, window, cx);
        }
        true
    }

    /// What may be opened on the paired chat in front, as its "+" offers it (and the Panoramica's
    /// «Nuova scheda», `pano`): exactly what its panel's changes open today, Media, Subagenti and
    /// the browser tabs its Computer's chat has; nothing of this Mac's own tools. A menu of the
    /// app's own hung from `anchor` (sidebar/menu.rs, as a local tab's).
    pub(crate) fn open_remote_chooser(&mut self, anchor: &str, pano: bool, window: &mut gpui::Window, cx: &mut gpui::Context<Self>) {
        use crate::sidebar::menu::{Entry, Item, Side};
        let front = self.current.clone();
        let Some(key) = front.chat().cloned() else { return };
        let choose = |label: String, glyph: &'static str, change: Change| {
            let front = front.clone();
            let item = Item::new(label).glyph(glyph);
            item.on(move |shell, _, cx| shell.remote_choose(&front, change.clone(), pano, cx)).entry()
        };
        let mut entries = vec![
            choose("Media".into(), "codexPhotos", Change::Select(Kind::Media)),
            choose(cadrega_i18n::t("shell.remote.subagentsAndOrchestra").into(), "codexRobot", Change::Select(Kind::Agents(None))),
        ];
        let pages: Vec<Entry> = self.browser_rows(&key).iter()
            .filter_map(|row| Some(choose(row.label().to_string(), "codexGlobeTab", Change::SelectId(Kind::Browser(row.id.clone()).name(&key)?))))
            .collect();
        if !pages.is_empty() {
            entries.push(Entry::Separator);
            entries.extend(pages);
        }
        self.open_menu_wide(anchor, entries, Side::Below, Some(260.), window, cx);
    }

    /// A choice of that menu, for the chat it was opened on only: in the Panoramica a tab not
    /// there yet arrives as a window more and the Panoramica stays, as a local chat's new tab.
    fn remote_choose(&mut self, front: &crate::front::Front, change: Change, pano: bool, cx: &mut gpui::Context<Self>) {
        if &self.current != front || self.overlay.is_some() || self.settings.is_some() || pano != self.pano_is_open() { return; }
        let Some(key) = front.chat().cloned() else { return };
        let page = match &change {
            Change::Select(kind) => kind.name(&key),
            _ => None,
        };
        let new = page.as_ref().is_some_and(|page| !self.window_panel(&key).tabs.iter().any(|kind| kind.name(&key).as_ref() == Some(page)));
        self.apply_panel_op(front, change, cx);
        if pano && new && let Some(page) = page {
            self.pano_arriving(page);
        }
        cx.notify();
    }

    /// Yield only the local job selection. The destination stays in this
    /// window's strip and never enters the shared workspace document.
    pub(crate) fn park_local_job(&mut self, owner: &str, cx: &mut gpui::Context<Self>) {
        let Some(key) = self.current.chat().cloned().filter(|k| k.here_id() == Some(owner)) else { return };
        let Some(mut layout) = self.sidebar.computers.panel(&key).filter(|p| p.shown()) else { return };
        layout.change(Change::Fold);
        self.leave_remote_target();
        self.present(crate::computers_view::Present::Panel(key, layout), cx);
        self.settle_keyboard();
    }

    pub(crate) fn apply_panel_op(&mut self, owner: &crate::front::Front, change: Change, cx: &mut gpui::Context<Self>) {
        if owner != &self.current { return; }
        // A folded local panel can contain only a job. Resolve its binding
        // again on reopen instead of having tabs.show create a blank tab.
        let change = if owner.here_chat().is_some() && matches!(change, Change::Open | Change::Side | Change::Full)
            && let Some(id) = self.panel_of(owner).active.filter(|id| id.starts_with(super::PREFIX)) {
            Change::SelectId(id)
        } else { change };
        let job = match &change {
            Change::Select(Kind::Job(_)) | Change::Close(Kind::Job(_)) => true,
            Change::SelectId(name) | Change::CloseId(name) => super::RemoteTab::for_owner(owner, name).is_some_and(|t| matches!(t.kind, Kind::Job(_))),
            Change::Fold | Change::Side | Change::Full | Change::Open => self.native_panel_owner(owner).is_some(),
            _ => false,
        };
        if let Some(id) = owner.local().filter(|_| !job) {
            // This Mac's chat: the core reduces these with the same rules a paired chat's panel
            // follows here (tab_engine.rs), through the one door every other way uses (`apply`).
            let op = match change {
                Change::SelectId(tab) => {
                    if self.native_panel_owner(owner).is_some() {
                        let local = crate::model::panel_for(self.model.as_ref().and_then(|m| m.workspace.as_ref()), owner, false);
                        if !local.tabs.iter().any(|t| t.id == tab) && !(tab == crate::model::CHAT_TAB && local.full) { return; }
                        self.park_local_job(id, cx);
                        if !local.open {
                            self.apply(vec![serde_json::json!({"type":"tabs.show","owner":id,"id":crate::header::new_id()}),
                                serde_json::json!({"type":"tab.select","owner":id,"tabId":tab})], cx);
                            return;
                        }
                    }
                    self.workspace_op(crate::workspace::WorkspaceOp::TabSelect {owner:id.into(),tab},cx);
                    cx.notify(); return
                }
                Change::Chat => {
                    self.workspace_op(crate::workspace::WorkspaceOp::TabSelect {owner:id.into(),tab:crate::model::CHAT_TAB.into()},cx);
                    cx.notify(); return
                }
                Change::CloseId(tab) => {self.close_tabs(vec![tab],cx); return}
                Change::Summary => {self.toggle_summary(cx); return}
                Change::Open | Change::Side => serde_json::json!({"type":"tabs.show","owner":id,"id":crate::header::new_id()}),
                Change::Fold => serde_json::json!({"type":"tabs.hide","owner":id}),
                Change::Full => serde_json::json!({"type":"view.set","owner":id,"view":"full","id":crate::header::new_id()}),
                Change::PinSummary => {self.toggle_activity_of(id,cx); return}
                _ => return,
            };
            self.apply(vec![op],cx);
            return;
        }
        let Some(key) = owner.chat().filter(|k| (job && k.computer().is_here()) || self.remote_listed(k)).cloned() else { return };
        let mut layout = if change == Change::PinSummary { self.sidebar.computers.panel(&key).unwrap_or_default() } else { self.window_panel(&key) };
        let change = match change {
            Change::SelectId(ref id) if id == crate::model::CHAT_TAB => Change::Chat,
            Change::SelectId(ref id) | Change::CloseId(ref id) => {
                let Some(tab) = super::RemoteTab::for_owner(owner,id) else { return };
                if !layout.tabs.contains(&tab.kind) { return; }
                if matches!(change,Change::CloseId(_)) { Change::Close(tab.kind) } else { Change::Select(tab.kind) }
            }
            Change::Summary => {self.toggle_summary(cx);return}
            Change::Choose => return,
            other => other,
        };
        if let Change::Close(Kind::Browser(ref id)) = change {
            let Some(page) = Kind::Browser(id.clone()).name(&key) else {return};
            if let Some(aim) = self.browser_aim(owner,&page) { self.remote_browser_command(&aim,super::browser::Op::Close,None,cx); }
            else { self.browser_notice(cadrega_i18n::t("shell.remote.thisPageCantBeClosed"),cx); }
            return;
        }
        if matches!(change,Change::Chat) && !(layout.open && layout.full) { return; }
        // Panoramica suspends the owner's observation. An existing window
        // may be selected there, but exposes no chat or input before reproof.
        let parked = self.pano_showing() && matches!(&change, Change::Select(k) if layout.tabs.contains(k));
        if let Change::Select(Kind::Job(id)) = &change && !parked && let Err(reason) = self.job_binding(&key, id) {
            self.sidebar.notice = Some((Some(key), reason.words().into()));
            cx.notify();
            return;
        }
        if key.computer().is_here() && change == Change::Fold {
            self.apply(vec![serde_json::json!({"type":"tabs.hide","owner":key.id()})], cx);
        }
        let pin_only = matches!(change,Change::PinSummary);
        let focus_job = matches!(change, Change::Select(Kind::Job(_)) | Change::SelectId(_));
        layout.change(change);
        let child = layout.selected().filter(|_| layout.shown()).and_then(|kind| match kind {
            Kind::Child(id) => crate::front::ChatKey::new(key.computer().clone(),id),
            _ => None,
        });
        if !pin_only {
            self.leave_remote_target();
            self.cancel_field();
            if child.is_none() && layout.shown() && let Some(tab) = layout.selected() {
                if matches!(tab, Kind::Job(_)) { self.keyboard.choose_job_root(owner.text()); }
                else { self.keyboard.choose_root(owner.text()); }
                if !tab.beside() && let Some(page) = tab.surface_name(&key) { self.retry_remote_tab(&key,&page); }
            }
        }
        self.present(crate::computers_view::Present::Panel(key,layout),cx);
        if focus_job { self.column.pending_job = self.exposed_job(); }
        if !pin_only && let Some(child) = child { self.enter_child_band(child); }
        self.settle_keyboard();
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keyboard::{Follow, Keyboard, Scene, owner};

    #[test]
    fn choosing_a_view_leaves_the_root_as_effective_recipient_and_preserves_window_shortcuts() {
        let front = "Studio/chat/one";
        let scene = Scene { layer:false, settings:false, pano:false, read_only:false, front, composer:"composer@Studio", bot:None, composer_meant:true };
        let available = |_: &str| Some(crate::keyboard::Page { generation:1, ready:true, placed:true });
        let mut keyboard = Keyboard::default();
        keyboard.choose_root(front.into());
        assert!(keyboard.at_root(front) && !keyboard.native_pressed(front));
        assert_eq!(owner(&scene,Some(&crate::keyboard::Pressed::Root{chat:front.into()}),available),None);
        let mut follow = Follow::default();
        assert!(follow.root());
        assert!(!follow.root());
        for (settings, layer) in [(true,false),(true,true),(false,true)] {
            let modal = Scene { settings,layer,..scene };
            assert_eq!(owner(&modal,Some(&crate::keyboard::Pressed::Root{chat:front.into()}),available),
                Some(if layer { crate::keyboard::OVERLAY } else { crate::keyboard::SETTINGS }));
        }
    }

    #[test]
    fn the_folded_bar_keeps_a_press_across_the_cold_landing_only() {
        let mut visibility = PanelVisibility::default();
        let mut exposure = 1;
        let target = |frames: &PanelVisibility, stamp, open| Target {
            tab: "tab@K/a/media".into(), page: "tab@K/a/media".into(), life: None, browser: None, exposure: frames.target_exposure(stamp, open),
        };
        visibility.observe(&mut exposure, false, false);
        visibility.observe(&mut exposure, true, true);
        let down = target(&visibility, exposure, false);
        visibility.observe(&mut exposure, true, false);
        visibility.observe(&mut exposure, true, false);
        let up = target(&visibility, exposure, false);
        for button in ["panel-open", "media-view"] {
            assert_eq!(down.control_id(button), up.control_id(button));
        }
        assert_eq!(exposure, 2);
        assert_ne!(down.exposure, target(&visibility, exposure, true).exposure);

        // A front change, fold or helper retirement advances the same page stamp immediately.
        assert_ne!(up.exposure, visibility.target_exposure(exposure + 1, false));
        visibility.observe(&mut exposure, false, false);
        visibility.observe(&mut exposure, true, false);
        assert_ne!(down.control_id("panel-open"), target(&visibility, exposure, false).control_id("panel-open"));
        assert_eq!(visibility.target_exposure(exposure, false), exposure);
    }

    #[test]
    fn returning_to_the_same_chat_retires_both_the_folded_bar_and_the_page() {
        let mut visibility = PanelVisibility::default();
        let mut exposure: u64 = 0;
        let mut arrive = |page: &str| {
            visibility.observe(&mut exposure, false, false);
            exposure += 1; // set_current leaves the preceding target, even during a crossing.
            visibility.observe(&mut exposure, true, true);
            visibility.observe(&mut exposure, true, false);
            let target = |open| Target { tab: page.into(), page: page.into(), life: Some(5), browser: None, exposure: visibility.target_exposure(exposure, open) };
            (target(false), target(true))
        };
        let (bar, page) = arrive("tab@K/a/media");
        for (next_bar, next_page) in [arrive("tab@K/b/media"), arrive("tab@K/a/media")] {
            assert_ne!(bar.control_id("panel-open"), next_bar.control_id("panel-open"));
            assert!(!page.receives(Some(&next_page.page), Some(&next_page)));
        }
    }

    #[test]
    fn a_page_changes_exposure_on_the_same_frames_as_before() {
        let frames = [(false, false), (false, true), (true, true), (true, false)];
        for (first, second) in frames.into_iter().flat_map(|first| frames.map(|second| (first, second))) {
            let mut visibility = PanelVisibility::default();
            let (mut current, mut expected, mut last) = (0, 0, None);
            for (uncovered, switching) in [first, second, first] {
                let visible = uncovered && !switching;
                if last.replace(visible).is_some_and(|old| old != visible) { expected += 1; }
                visibility.observe(&mut current, uncovered, switching);
                assert_eq!(current, expected);
                assert_eq!(visibility.target_exposure(current, true), expected);
            }
        }
    }

    #[test]
    fn the_frame_the_person_pressed_is_the_only_target_even_on_a_return_to_the_same_chat() {
        let first = Target { tab:"tab@K/same/media".into(), page:"tab@K/same/media".into(), life:Some(19), exposure:8, browser:None };
        for page in [first.page.as_str(), "tab@J/same/media", "tab@K/other/media", "composer"] {
            for life in [None, Some(19), Some(20)] { for exposure in [8,9] {
                let now = Target {tab:page.into(),page:page.into(),life,exposure,browser:None};
                let same = page == first.page && life == first.life && exposure == first.exposure;
                assert_eq!(first.receives(Some(page),Some(&now)),same);
                assert!(!first.receives(Some(page),None));
                assert_eq!(first.control_id("media-fold") == now.control_id("media-fold"),same);
                assert_eq!(first.is_page(page,life.unwrap_or(0)), page == first.page && life == first.life);
            }}
        }
    }

    #[test]
    fn a_cold_body_and_two_overlapping_bodies_have_no_pointer_destination() {
        let place = crate::surfaces::Place::at_home(100., 50., 250., 300.);
        let target = Target { tab: "tab@K/same/media".into(), page: "tab@K/same/media".into(), life: Some(4), exposure: 8, browser: None };
        let ready = || Drawn { place, accepts: Some(target.clone()) };
        let cold = || Drawn { place, accepts: None };
        for hit in [Some("composer"), Some(target.page.as_str()), None] {
            assert!(!Drawn::permits(&[cold()], 150., 60., hit, Some(&target)));
            assert!(!Drawn::permits(&[ready(), cold()], 150., 60., hit, Some(&target)));
        }
        assert!(Drawn::permits(&[ready()], 150., 60., Some(&target.page), Some(&target)));
        assert!(!Drawn::permits(&[], 150., 60., Some(&target.page), Some(&target)));
        assert!(Drawn::permits(&[cold()], 20., 30., Some("composer"), None));
    }

    /// Two Subagenti tabs on the chat's one page are two targets: a press drawn for one is not
    /// the other's (its "×", its tab, its fold), while the page that takes the pointer and the
    /// keyboard is the same document with the same life.
    #[test]
    fn two_subagent_tabs_on_one_page_are_two_targets_and_one_document() {
        let page = "tab@K/same/agents";
        let tab = |name: &str| Target { tab: name.into(), page: page.into(), life: Some(7), exposure: 3, browser: None };
        let (list, one, two) = (tab(page), tab("tab@K/same/agents/e1"), tab("tab@K/same/agents/e2"));
        for control in ["panel-tab", "tab-close", "media-fold", "panel-add"] {
            let ids = [&list, &one, &two].map(|t| t.control_id(control));
            assert!(ids[0] != ids[1] && ids[1] != ids[2] && ids[0] != ids[2], "{control}");
            assert_eq!(one.control_id(control), format!("{control}:tab@K/same/agents/e1#7:3"));
        }
        assert!(one != two && one != list);
        // The document is one: its hit and its keyboard press are the page's, whichever tab is in front.
        for target in [&list, &one, &two] {
            assert!(target.is_page(page, 7));
            assert!(!target.is_page(&target.tab, 8));
            assert!(target.receives(Some(page), Some(target)));
        }
        assert!(!one.is_page("tab@K/same/agents/e1", 7), "a tab's name is not its page's");
        // A press held for the tab that was in front is not taken by the one in front now.
        assert!(!one.receives(Some(page), Some(&two)));
        let place = crate::surfaces::Place::at_home(100., 50., 250., 300.);
        let frame = [Drawn { place, accepts: Some(two.clone()) }];
        assert!(Drawn::permits(&frame, 150., 60., Some(page), Some(&two)));
        assert!(!Drawn::permits(&frame, 150., 60., Some(page), Some(&one)));
        assert!(!Drawn::permits(&frame, 150., 60., Some("tab@K/same/agents/e2"), Some(&two)), "no page has a tab's name");
    }
}
