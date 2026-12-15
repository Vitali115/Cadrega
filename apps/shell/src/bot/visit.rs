use crate::front::{ChatKey, Computer, Front, Pin};
use crate::protocol::{FromHelper, Request, SurfaceQuery};
use crate::shell::{OVERLAY, Shell};
use crate::surfaces::Place;
use gpui::Context;
use serde_json::{Value, json};

pub(crate) struct Form {
    home: Computer,
    /// The name shown at selection survives loss of the pairing for this visit alone.
    home_name: Option<String>,
    visit: u64,
    page: String,
    life: Option<u64>,
    draft: Option<Value>,
    created: Option<(uuid::Uuid, ChatKey)>,
}

impl Form {
    fn new(home: Computer, home_name: Option<String>, visit: u64, draft: Option<Value>) -> Self {
        let page = home.pin().map_or_else(|| OVERLAY.into(), |pin| format!("bot-create@{pin}/{visit}"));
        Self { home, home_name, visit, page, life: None, draft, created: None }
    }
}

/// A carry crosses from the document being dismissed to the newly selected one. Copy
/// the admitted fields individually so no provider selection or page-private data travels.
fn carried(value: &Value) -> Option<Value> {
    let name = value.get("name")?.as_str()?;
    let shape = value.get("shape")?.as_str()?;
    let color = value.get("color")?.as_str()?;
    if name.encode_utf16().count() > 160 || !crate::kit::faces::SHAPES.contains(&shape) || !crate::kit::faces::COLORS.contains(&color) { return None; }
    let mut out = json!({"name":name,"shape":shape,"color":color});
    if let Some(description) = value.get("description") {
        let text = description.as_str()?;
        if text.encode_utf16().count() > 12_000 { return None; }
        out["description"] = Value::String(text.into());
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_four_form_fields_cross_the_visit_with_the_contracts_utf16_limits() {
        let fixture: Value = serde_json::from_str(include_str!("../../../../packages/contracts/src/fixtures/bot-pages/shell-contract.json")).unwrap();
        let draft = &fixture["botHomes"]["valid"][1]["value"]["draft"];
        let mut form = draft.clone();
        form["selection"] = json!({"provider":"other","model":"private","effort":"high"});
        form["attachment"] = json!("file-on-old-home");
        assert_eq!(carried(&form).as_ref(), Some(draft));
        form["name"] = "🟦".repeat(80).into();
        form["description"] = "🟦".repeat(6_000).into();
        assert!(carried(&form).is_some());
        form["description"] = "🟦".repeat(6_001).into();
        assert!(carried(&form).is_none());
        form["description"] = "".into();
        form["name"] = "🟦".repeat(81).into();
        assert!(carried(&form).is_none());
    }

    #[test]
    fn losing_the_remote_creation_visit_names_its_home_and_warns_only_before_confirmation() {
        use crate::broker::{Broker, Said, protocol::FromBroker, supervisor::fake};
        use crate::computer_helpers::Starter;
        use crate::helper::{Helper, Pieces};
        use gpui::AppContext;
        let pin = Pin::new(&"K".repeat(43)).unwrap();
        let mut app = gpui::TestAppContext::single();
        let shell = app.new(|cx| Shell::new(Helper::ready_for_test(), cx));
        shell.update(&mut app, |s, _| {
            let (launch, _) = fake::launch(&std::env::temp_dir(), String::new(), None);
            let (mut broker, _mail) = Broker::new(launch);
            broker.hear(Said::Attached { attachment: 1 });
            for value in [
                json!({"type":"computers","list":[{"computer":pin.as_str(),"name":"Mac mini","incarnation":"1:2:3",
                    "status":{"reach":{"state":"reachable"},"access":{"state":"ok"},"version":{"state":"same","here":"1"}}}]}),
                json!({"type":"catalog","computer":pin.as_str(),"incarnation":"1:2:3","generation":{"start":"00112233aabbccdd","n":1},"live":true,"total":0,"rows":[]}),
            ] { broker.hear(Said::Frame { attachment: 1, frame: FromBroker::parse(&value.to_string()).unwrap() }); }
            s.broker = Some(broker);
            s.column.on = true;
            s.computers.starter = Some(Starter { pieces: Pieces { app: Default::default(), electron: Default::default(), packaged: false },
                switches: vec![], environment: Default::default() });
            let home = Computer::Paired(pin.clone());
            s.start_bot_form(home.clone(), None);
            assert!(s.bot.form.is_some());
            s.close_bot_form();
            s.bot_form_lost(&pin);
            assert!(s.sidebar.notice.is_none(), "the person closed this visit");

            s.start_bot_form(home.clone(), None);
            let broker = s.broker.take();
            s.bot_form_lost(&pin);
            assert!(s.bot.form.is_none());
            assert_eq!(s.sidebar.notice.take().map(|(_, words)| words).as_deref(),
                Some("La bozza non è più disponibile. Se avevi premuto «Crea», il Bot potrebbe già esistere su «Mac mini». Controlla prima di crearlo di nuovo."));
            s.broker = broker;
            s.start_bot_form(home.clone(), None);
            s.bot.form.as_mut().unwrap().created = Some((uuid::Uuid::nil(), ChatKey::new(home, "new-bot").unwrap()));
            s.bot_form_lost(&pin);
            assert!(s.bot.form.is_none() && s.sidebar.notice.is_none(), "bot.created already confirmed the creation");
        });
        app.quit();
    }
}

impl Shell {
    pub(crate) fn bot_visit_observation(&self) -> Value {
        let Some(form) = self.bot.form.as_ref() else { return Value::Null };
        json!({
            "on":form.home.pin().map(Pin::as_str), "visit":form.visit, "page":form.page,
            "wire":self.helper.generation(&form.page), "exposed":self.bot_form_exposed(&form.page,form.visit),
            "carry":form.draft.as_ref().and_then(Value::as_object).map(|d| json!({
                "fields":d.keys().collect::<Vec<_>>(), "shape":d.get("shape"), "color":d.get("color")
            }))
        })
    }

    pub(crate) fn exposed_bot_form(&self) -> Option<(&str, u64)> {
        let form = self.bot.form.as_ref()?;
        self.bot_form_exposed(&form.page, form.visit).then_some((form.page.as_str(), form.visit))
    }

    pub(crate) fn bot_overlay_page(&self) -> &str {
        self.bot.form.as_ref().map_or(OVERLAY, |f| f.page.as_str())
    }

    fn bot_home_available(&self, pin: &Pin) -> bool {
        self.launcher_on() && self.launcher_offers(pin) && self.launch_selectable(pin) && self.computer_reachable_now(pin)
            && self.paired_entry(pin).is_some_and(|e| crate::paired::readable(e).is_some())
            && !self.computers.clients.stopped_for_good(pin)
    }

    /// The paired Computers a Bot can be made on from this window, each with whether it can be
    /// asked now: the form's choices, and the sidebar's «+» (sidebar/bots.rs `new_bot`).
    pub(crate) fn bot_homes(&self) -> Vec<(&crate::broker::model::ComputerEntry, bool)> {
        if !self.launcher_on() { return Vec::new(); }
        self.paired_entries().iter().filter(|e| self.launcher_offers(&e.pin)).take(64).map(|e| (e, self.bot_home_available(&e.pin))).collect()
    }

    fn bot_choices(&self, selected: &Computer, ready: bool) -> Vec<Value> {
        let mut choices = vec![json!({"computer":null,"name":cadrega_i18n::t("shell.sidebar.thisMac"),"available":!selected.is_here() || ready})];
        for (entry, reachable) in self.bot_homes() {
            let available = reachable && (selected.pin() != Some(&entry.pin) || ready);
            let reason = if !reachable { Some(cadrega_i18n::t("shell.sidebar.computerUnavailableRightNow")) }
                else if !available { Some(cadrega_i18n::t("shell.sidebar.waitingForTheForm")) } else { None };
            choices.push(json!({"computer":entry.pin.as_str(),"name":entry.name,"available":available,"reason":reason}));
        }
        choices
    }

    pub(crate) fn close_bot_form(&mut self) {
        let Some(form) = self.bot.form.take() else { return };
        self.surfaces.context(&self.helper, &form.page, json!({"botHomes":null}));
        if form.home.pin().is_some() {
            self.surfaces.close(&self.helper, &form.page);
            self.helper.release_page(&form.page);
        }
        self.overlay = None;
    }

    pub(crate) fn start_bot_form(&mut self, home: Computer, draft: Option<Value>) {
        if let Some(pin) = home.pin() && !self.bot_home_available(pin) {
            self.sidebar.notice = Some((self.current.chat().cloned(), cadrega_i18n::t("shell.sidebar.computerUnavailableRightNow").into()));
            return;
        }
        self.close_bot_form();
        self.cancel_field();
        self.overlay_layer += 1;
        self.overlay = Some(json!({"kind":"bot.create","layer":self.overlay_layer}));
        let home_name = home.pin().and_then(|pin| self.paired_entry(pin)).map(|entry| entry.name.clone());
        self.bot.form = Some(Form::new(home, home_name, self.overlay_layer, draft));
    }

    fn bot_form_exposed(&self, page: &str, visit: u64) -> bool {
        !self.pano_showing() && self.pending_chat().is_none() && self.switch.is_none()
            && self.bot.form.as_ref().is_some_and(|f| f.visit == visit && f.page == page && f.life.is_some()
            && self.surfaces.generation(page) == f.life && self.surfaces.is_ready(page) && self.surfaces.placed(page).is_some())
    }

    pub(crate) fn bot_form_request(&mut self, page: &str, request: Request, cx: &mut Context<Self>) {
        match request {
            Request::BotHomeClose { visit } if self.bot_form_exposed(page, visit) => self.close_bot_form(),
            Request::BotHomeSelect { visit, computer, draft } if self.bot_form_exposed(page, visit) => {
                let home = match computer {
                    Value::Null => Computer::Here,
                    Value::String(pin) => match Pin::new(&pin) { Some(p) => Computer::Paired(p), None => return },
                    _ => return,
                };
                if self.bot.form.as_ref().is_some_and(|f| f.home == home) { return; }
                let carry = match draft { Some(value) => match carried(&value) { Some(d) => Some(d), None => return }, None => None };
                self.start_bot_form(home, carry);
            }
            Request::BotCreated { visit, create_id, chat_id } if self.bot_form_exposed(page, visit) => {
                let Some(form) = self.bot.form.as_mut() else { return };
                let Ok(id) = uuid::Uuid::try_parse(&create_id) else { return };
                if !id.hyphenated().to_string().eq_ignore_ascii_case(&create_id) { return; }
                let Some(key) = ChatKey::new(form.home.clone(), &chat_id) else { return };
                if form.created.as_ref().is_some_and(|old| old != &(id, key.clone())) { return; }
                form.created = Some((id, key));
                self.land_created_bot(cx);
            }
            _ => return,
        }
        self.settle_keyboard();
        cx.notify();
    }

    fn land_created_bot(&mut self, cx: &mut Context<Self>) {
        if self.pending_chat().is_some() || self.switch.is_some() || self.pano_showing() { return; }
        let Some((_, key)) = self.bot.form.as_ref().and_then(|f| f.created.clone()) else { return };
        let confirmed = match key.computer() {
            Computer::Here => self.model.as_ref().and_then(|m| m.state.conversation(key.id()))
                .is_some_and(|c| c.bot.is_some() && c.group.is_none() && c.bot_deleted_at.unwrap_or(0.) == 0.),
            Computer::Paired(_) => self.remote_bot_profile(&key),
        };
        if confirmed {
            self.close_bot_form();
            self.go_to(Front::Chat(key), 1., 0., cx);
        }
    }

    pub(crate) fn bot_form_frame(&mut self, view: cocoa::base::id, cx: &mut Context<Self>) {
        self.land_created_bot(cx);
        let Some(form) = &self.bot.form else { return };
        let (home, visit, page) = (form.home.clone(), form.visit, form.page.clone());
        if let Some(pin) = home.pin() {
            if !self.launcher_offers(pin) || self.computers.clients.stopped_for_good(pin) { self.bot_form_lost(pin); return; }
            if self.bot_home_available(pin) { self.computer_wanted(pin, cx); }
            let Some(live) = self.computers.live.get(pin) else { return };
            if !self.surfaces.has(&page) {
                self.helper.hold_page(&page, live.helper.clone());
                self.surfaces.open(&self.helper, &page, SurfaceQuery::BotCreate { visit:visit.to_string() }, (self.frame.width,self.frame.height));
            }
            self.surfaces.resize(&self.helper, &page, (self.frame.width,self.frame.height));
            if !view.is_null() { self.surfaces.place(view, &self.helper, &page, Place { top:true, ..Place::at_home(0.,0.,self.frame.width,self.frame.height) }); }
        }
        let choices = self.bot_choices(&home, self.surfaces.is_ready(&page));
        let Some(form) = self.bot.form.as_mut() else { return };
        form.life = self.surfaces.generation(&page);
        let mut context = json!({"botHomes":{"visit":visit,"choices":choices,"on":home.pin().map(Pin::as_str),"draft":form.draft}});
        if home.pin().is_some() { context["visible"] = true.into(); self.tell_window_look(&mut context); }
        self.surfaces.context(&self.helper, &page, context);
    }

    pub(crate) fn bot_form_lost(&mut self, pin: &Pin) {
        let Some(form) = self.bot.form.as_ref().filter(|f| f.home.pin() == Some(pin)) else { return };
        let caution = form.created.is_none().then(|| {
            let name = self.paired_entry(pin).map(|entry| entry.name.as_str()).or(form.home_name.as_deref());
            let home = name.filter(|s| !s.is_empty()).map_or_else(|| cadrega_i18n::t("shell.sidebar.thatComputer").into(), |s| format!("«{s}»"));
            cadrega_i18n::tf("shell.sidebar.theDraftIsNoLonger", &[("home", &(home).to_string())])
        });
        self.close_bot_form();
        if let Some(words) = caution { self.sidebar.notice = Some((None, words)); }
    }

    pub(crate) fn bot_form_event(&self, pin: &Pin, page: &str, wired: &crate::helper::Wired, message: &FromHelper) -> bool {
        let Some(form) = self.bot.form.as_ref().filter(|f| f.home.pin() == Some(pin) && f.page == page) else { return false };
        if !wired.0.iter().any(|(id, generation)| id == page && self.helper.generation(page) == Some(*generation)) { return false; }
        match message {
            FromHelper::Layers { .. } | FromHelper::SurfaceReady { .. } | FromHelper::Drawn { .. } | FromHelper::Gone { .. }
            | FromHelper::Cursor { .. } | FromHelper::Accessibility { .. } | FromHelper::Held { .. } | FromHelper::Anomaly { .. } => true,
            FromHelper::Request { request: Request::BotHomeSelect { .. } | Request::BotHomeClose { .. } | Request::BotCreated { .. }
                | Request::Occluded { .. } | Request::Scrollers { .. }, .. } => self.bot_form_exposed(page, form.visit),
            FromHelper::Caret { .. } | FromHelper::Field { .. } | FromHelper::Dropped { .. }
            | FromHelper::Request { request: Request::Shortcut { .. }, .. } => self.bot_form_exposed(page,form.visit) && self.surfaces.focused.as_deref() == Some(page),
            _ => false,
        }
    }
}
