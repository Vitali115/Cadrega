//! Authority for one browser page comes from its Computer. The frame that was
//! actually presented comes back separately from the numbered viewer surface.
use super::{Kind, Watch};
use crate::front::{ChatKey, Front};
use crate::protocol::ToHelper;
use gpui::{Context, Window};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Copy, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Access { On, Off, Old }

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Picture {
    pub page_id: String,
    pub page_life: u64,
    pub document: u64,
    pub geometry: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HostTarget {
    #[serde(flatten)]
    pub picture: Picture,
    pub control_generation: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) struct Envelope {
    pub exposure: u64,
    #[serde(flatten)]
    pub host: HostTarget,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Serialize)]
#[serde(tag="kind", rename_all="lowercase")]
pub(crate) enum Holder {
    Agent,
    Local,
    Remote {
        #[serde(default, skip_serializing_if = "String::is_empty")]
        computer: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        window: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all="camelCase")]
pub(crate) struct PageState {
    #[serde(flatten)]
    pub target: HostTarget,
    pub holder: Holder,
    pub controlling: bool,
    pub agent_waiting: bool,
    pub back: bool,
    pub forward: bool,
    #[serde(rename = "loading")]
    pub _loading: bool,
    #[serde(default)]
    pub closed: bool,
}

impl PageState {
    pub fn ours(&self) -> bool {
        self.controlling && !self.closed && matches!(&self.holder,
            Holder::Remote { computer, window } if !computer.is_empty() && !window.is_empty())
    }
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all="lowercase")]
pub(crate) enum Op { Take, Release, Navigate, Back, Forward, Reload, Close }

/// A native control closes over this value when drawn. Its lifetime and exposure
/// distinguish an A → B → A even if the mini's site stayed exactly as it was.
#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct Aim {
    pub owner: ChatKey,
    pub watch: u64,
    pub id: String,
    pub surface: String,
    pub life: Option<u64>,
    pub target: Envelope,
}

impl Aim {
    pub fn control_id(&self, name: &str) -> String {
        let host = &self.target.host;
        let picture = &host.picture;
        format!("browser.{name}:{}#{}:{}:{}:{}:{}:{}:{}:{}", self.surface,
            self.life.unwrap_or(0), self.watch, self.target.exposure, picture.page_id,
            picture.page_life, picture.document, picture.geometry, host.control_generation)
    }
}

#[derive(Default)]
pub(crate) struct WindowState {
    pub mouse_button: gpui::MouseButton,
    pub modifiers: gpui::Modifiers,
    pub take: Option<Aim>,
    // Granted by the mini. The first paint for this target can now give the viewer the keys.
    pub focus: Option<(String, u64, u64, HostTarget)>,
    pub address: Option<(Aim, gpui::Entity<crate::textfield::TextField>)>,
    pub open: Option<Open>,
}

pub(crate) struct Open {
    pub owner: ChatKey,
    pub from: String,
    pub generation: u64,
    pub exposure: u64,
    pub conversation: String,
    pub page_id: String,
    pub request_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Presented {
    pub surface: String,
    pub life: u64,
    pub exposure: u64,
    pub picture: Picture,
}

impl Watch {
    /// The server command returns the mini's live page id. A saved workspace row
    /// that adopted that page can have a different id, including in a pinned tab.
    pub(super) fn held_row_for_page(&self, conversation: &str, page: &str) -> Option<&str> {
        self.rows.iter().find(|row|
            row.page_chat.as_deref() == Some(conversation) && row.page_id.as_deref() == Some(page)
                && self.state(&row.id).is_some_and(PageState::ours)
        ).map(|row| row.id.as_str())
    }

    pub fn state(&self, id: &str) -> Option<&PageState> {
        self.states.get(id).filter(|s| self.access == Some(Access::On) && !s.closed)
    }

    pub fn update(&mut self, owner: &str, watch: u64, seq: u64, id: String, state: PageState) -> bool {
        if !self.accepts(owner, watch) || self.access != Some(Access::On)
            || self.seq.is_some_and(|n| seq <= n)
            || !self.rows.iter().any(|r| r.id == id && r.page_id.as_ref() == Some(&state.target.picture.page_id)) { return false; }
        self.seq = Some(seq);
        self.states.insert(id,state);
        true
    }
}

impl crate::shell::Shell {
    pub(crate) fn browser_watch(&self, key: &ChatKey) -> Option<&Watch> {
        let watch = &self.computers.live.get(key.computer().pin()?)?.browsers;
        (watch.owner.as_deref() == Some(key.id())).then_some(watch)
    }

    pub(crate) fn browser_aim(&self, front: &Front, surface: &str) -> Option<Aim> {
        if front != &self.current { return None; }
        let tab = crate::remote_tab::RemoteTab::for_owner(front, surface)?;
        let Kind::Browser(id) = tab.kind else {return None};
        let watch = self.browser_watch(&tab.owner)?;
        let host = watch.state(&id)?.target.clone();
        Some(Aim { watch: watch.visit, owner: tab.owner, id, surface: surface.into(),
            life:self.surfaces.generation(surface), target:Envelope { exposure:self.computers.panel_exposure + 1, host } })
    }

    pub(crate) fn browser_context(&self, page: &str) -> Value {
        let Some((tab, None)) = crate::remote_tab::parse(page) else {return Value::Null};
        let Kind::Browser(id) = tab.kind else {return Value::Null};
        let Some(watch) = self.browser_watch(&tab.owner) else {return Value::Null};
        let row = watch.rows.iter().find(|r| r.id == id);
        let state = watch.state(&id);
        let card = match watch.access {
            Some(Access::Off) => Some("off"), Some(Access::Old) => Some("old"),
            _ if row.is_none() => Some("closed"),
            _ if row.is_some_and(|r| r.page_id.is_none()) => Some("saved"),
            _ if watch.states.get(&id).is_some_and(|s| s.closed) => Some("closed"),
            _ => None,
        };
        let paused = self.pano_showing() || self.switch.is_some() || self.pending_chat().is_some() || self.modal()
            || self.sight == Some(false) || self.front_tab().as_deref() != Some(page);
        let picture = state.map(|s| &s.target.picture);
        json!({"id":id,"exposure":self.computers.panel_exposure+1,"pageId":row.and_then(|r| r.page_id.as_deref()),
            "pageLife":picture.map_or(0,|p|p.page_life), "document":picture.map_or(0,|p|p.document),
            "geometry":picture.map_or(0,|p|p.geometry), "controlGeneration":state.map_or(0,|s|s.target.control_generation),
            "controlling":state.is_some_and(PageState::ours),"agentWaiting":state.is_some_and(|s| s.agent_waiting),
            "card":card,"paused":paused || state.is_none()})
    }

    pub(crate) fn browser_presented(&mut self, surface: &str, exposure: u64, picture: Option<Picture>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(aim) = self.browser_aim(&self.current, surface) else { return };
        if exposure != aim.target.exposure || self.remote_panel_context(surface).is_null() { return; }
        let Some(life) = aim.life else { return };
        let Some(watch) = aim.owner.computer().pin().and_then(|p|self.computers.live.get_mut(p)).map(|l| &mut l.browsers) else {return};
        if picture.as_ref().is_some_and(|p| p != &aim.target.host.picture) {return;}
        watch.presented = picture.map(|picture| Presented {surface:surface.into(),life,exposure,picture});
        self.bind_browser_input(surface);
        self.focus_browser_if_presented(surface,window);
        cx.notify();
    }

    fn focus_browser_if_presented(&mut self, surface:&str, window:&mut Window) {
        let Some(aim) = self.browser_input_aim(surface) else {return};
        if self.computers.browser.focus.as_ref().is_some_and(|(page,visit,exposure,host)|
            page == surface && *visit == aim.watch && *exposure == aim.target.exposure && host == &aim.target.host) {
            self.press_keyboard(Some(surface));
            window.focus(&self.surface_focus);
        }
    }

    pub(crate) fn browser_input_aim(&self, page: &str) -> Option<Aim> {
        let aim = self.browser_aim(&self.current,page)?;
        let watch = self.browser_watch(&aim.owner)?;
        if !watch.state(&aim.id)?.ours() || self.remote_panel_context(page).is_null()
            || self.sight == Some(false) || !self.surfaces.is_ready(page) || self.surfaces.placed(page)?.opacity < crate::pano::POINTER_OPACITY {return None;}
        let seen = watch.presented.as_ref()?;
        (seen.surface == page && Some(seen.life) == aim.life && seen.exposure == aim.target.exposure
            && seen.picture == aim.target.host.picture).then_some(aim)
    }

    pub(crate) fn bind_browser_input(&mut self, page:&str) {
        let target = self.browser_input_aim(page).map(|a| a.target);
        if target.is_none() {
            self.surfaces.finish_bound_field(&self.helper, page, false);
        }
        if self.helper.other_for(page).is_some_and(|h| h.bind_browser(page,target)) {
            self.sidebar.notice = Some((None,cadrega_i18n::t("shell.remote.thePageChangedTryThe").into()));
        }
    }

    pub(crate) fn forget_browser_picture(&mut self,page:&str) {
        if let Some(helper) = self.helper.other_for(page) {helper.bind_browser(page,None);}
        if self.keyboard.remote_pressed().is_some_and(|(name,_)| name == page) {
            self.keyboard.choose_root(self.current.text());
        }
        if self.pointer_surface.as_ref().is_some_and(|(name,_)| name == page) {self.pointer_surface = None;}
        self.surfaces.close(&self.helper,page);
    }

    pub(crate) fn disarm_browser_input(&mut self) {
        let Some(page) = self.front_tab().filter(|id| crate::remote_tab::is_browser(id)) else { return };
        let original = self.browser_input_aim(&page).is_some();
        self.surfaces.finish_bound_field(&self.helper, &page, original);
        if self.helper.other_for(&page).is_some_and(|h| h.bind_browser(&page, None)) {
            self.sidebar.notice = Some((None,cadrega_i18n::t("shell.remote.thePageChangedTryThe").into()));
        }
    }

    pub(crate) fn browser_replacement(
        &mut self, page: &str, range: Option<&std::ops::Range<usize>>, continuing_mark: bool, cx: &mut Context<Self>,
    ) -> Result<Option<crate::ime::ConfirmedRange>, ()> {
        if !crate::remote_tab::is_browser(page) { return Ok(None); }
        if self.browser_input_aim(page).is_none() {
            self.browser_notice(cadrega_i18n::t("shell.remote.videoInterruptedResumeWhenThe"), cx);
            return Err(());
        }
        self.surfaces.text.browser_replacement(range, continuing_mark).inspect_err(|_| {
            self.browser_notice(cadrega_i18n::t("shell.remote.theMiniDidntConfirmThe"), cx);
        })
    }

    pub(crate) fn browser_notice(&mut self, text: &str, cx: &mut Context<Self>) {
        self.sidebar.notice = Some((None, text.into()));
        cx.notify();
    }

    pub(crate) fn remote_browser_command(&mut self, aim: &Aim, op: Op, url: Option<String>, cx: &mut Context<Self>) {
        if self.browser_aim(&self.current,&aim.surface).as_ref() != Some(aim) {
            return self.stale_panel_request(cx);
        }
        let Some(state) = self.browser_watch(&aim.owner).and_then(|w|w.state(&aim.id)) else {return};
        if op == Op::Take {
            if !matches!(state.holder, Holder::Agent) { return self.browser_notice(cadrega_i18n::t("shell.remote.someoneIsAlreadyControllingThis"),cx); }
            self.computers.browser.take = Some(aim.clone());
        } else if !state.ours() {
            return self.browser_notice(cadrega_i18n::t("shell.remote.takeControlToUseThis"),cx);
        }
        if let Some(live) = aim.owner.computer().pin().and_then(|p| self.computers.live.get(p)) {
            live.helper.send(&ToHelper::BrowserControl { owner:aim.owner.id().into(),watch:aim.watch,id:aim.id.clone(),op,target:aim.target.clone(),url });
        }
    }

    pub(crate) fn finish_browser_open(&mut self, cx: &mut Context<Self>) {
        let Some(open) = self.computers.browser.open.as_ref() else {return};
        let context = self.remote_panel_context(&open.from);
        if !self.current.is(&open.owner) || context["exposure"].as_u64() != Some(open.exposure)
            || self.surfaces.generation(&open.from) != Some(open.generation) || self.surfaces.placed(&open.from).is_none() {
            self.computers.browser.open = None;
            self.stale_panel_request(cx);
            return;
        }
        let Some(id) = self.browser_watch(&open.owner)
            .and_then(|watch| watch.held_row_for_page(&open.conversation, &open.page_id))
            .map(str::to_owned) else { return };
        let open = self.computers.browser.open.take().unwrap();
        self.close_summary(cx);
        let kind = Kind::Browser(id);
        let Some(page) = kind.name(&open.owner) else {return};
        self.apply_panel_op(&self.current.clone(), super::super::Change::Select(kind), cx);
        if let Some(aim) = self.browser_aim(&self.current, &page) {
            self.computers.browser.focus = Some((page,aim.watch,aim.target.exposure,aim.target.host));
        }
    }

    pub(crate) fn browser_refused(&mut self, pin: &crate::front::Pin, owner:&str, watch:u64, id:&str, op:Op, reason:&str, cx:&mut Context<Self>) {
        let Some(live) = self.computers.live.get(pin) else {return};
        if !live.browsers.accepts(owner,watch) {return;}
        if op == Op::Take && self.computers.browser.take.as_ref().is_some_and(|a| a.watch == watch && a.id == id) {
            self.computers.browser.take = None;
        }
        self.browser_notice(match reason {
            "off" => cadrega_i18n::t("shell.remote.remoteBrowsingIsOffOn"),
            "gone" => cadrega_i18n::t("shell.remote.thisPageIsClosed"),
            "held" | "notHolder" => cadrega_i18n::t("shell.remote.someoneElseControlsThePage"),
            "url" => cadrega_i18n::t("shell.remote.theMinisBrowserRejectedThis"),
            "control" => cadrega_i18n::t("shell.remote.controlOfThePageChanged"),
            "life" | "document" | "geometry" => cadrega_i18n::t("shell.remote.thePageChangedTryThe"),
            _ => cadrega_i18n::t("shell.remote.theComputerCouldntRunThe"),
        }, cx);
    }

    pub(crate) fn browser_state(&mut self, key: ChatKey, visit:u64, seq:u64, id:String, state:PageState, window:&mut Window, cx:&mut Context<Self>) {
        if !self.current.is(&key) {return;}
        let Some(live) = key.computer().pin().and_then(|p|self.computers.live.get_mut(p)) else {return};
        let before = live.browsers.state(&id).map(|s| (s.target.clone(),s.ours()));
        if !live.browsers.update(key.id(),visit,seq,id.clone(),state) {return;}
        let now = live.browsers.state(&id).cloned();
        let was_ours = before.as_ref().is_some_and(|(_, ours)| *ours);
        let ours = now.as_ref().is_some_and(PageState::ours);
        if before.is_none() && let Some(first) = &now {
            let mut panel = self.sidebar.computers.panel(&key).unwrap_or_default();
            if panel.first_browser_state(&id, &first.holder) {
                self.present(crate::computers_view::Present::Panel(key.clone(), panel), cx);
            }
        }
        let page = Kind::Browser(id.clone()).name(&key).unwrap();
        if before.as_ref().is_some_and(|(old,_)| now.as_ref().is_none_or(|s| &s.target != old)) {
            self.surfaces.finish_bound_field(&self.helper, &page, false);
        }
        if before.as_ref().is_some_and(|(old,_)| now.as_ref().is_none_or(|s| s.target.picture.page_life != old.picture.page_life)) {
            self.forget_browser_picture(&page);
        }
        if was_ours && !ours && self.keyboard.remote_pressed().is_some_and(|(p,_)|p == page) {
            self.keyboard.choose_root(self.current.text());
            self.settle_keyboard();
        }
        if let Some(take) = &self.computers.browser.take && take.surface == page && take.watch == visit
            && now.as_ref().is_none_or(|s| s.target.control_generation != take.target.host.control_generation) {
            let take = self.computers.browser.take.take().unwrap();
            if ours && now.as_ref().is_some_and(|s| s.target.picture == take.target.host.picture)
                && self.remote_shown().is_some_and(|t|t.page == page)
                && self.surfaces.generation(&page) == take.life && self.computers.panel_exposure + 1 == take.target.exposure {
                if let Some(granted) = now.as_ref() {
                    self.computers.browser.focus = Some((page.clone(),visit,take.target.exposure,granted.target.clone()));
                }
            }
        }
        self.bind_browser_input(&page);
        self.finish_browser_open(cx);
        self.focus_browser_if_presented(&page,window);
        cx.notify();
    }
}
