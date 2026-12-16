//! Navigation is native, but the mini grants control and performs each command.
use crate::front::Front;
use crate::motion::Rect;
use crate::remote_tab::browser::{Aim, Holder, Op, PageState};
use crate::shell::Shell;
use crate::textfield::{FieldEvent, FieldStyle, TextField};
use gpui::{AnyElement, Context, Focusable, IntoElement, ParentElement, SharedString, Styled, Window, div, prelude::*, px};

#[derive(Clone, Copy)]
enum Button { Address, Command(Op) }

impl Button {
    fn name(self) -> &'static str {
        match self {
            Self::Address => "address",
            Self::Command(op) => match op {
                Op::Back => "back", Op::Forward => "forward", Op::Reload => "reload",
                Op::Take => "take", Op::Release => "release", Op::Close => "close", Op::Navigate => "navigate",
            }
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Address => cadrega_i18n::t("shell.panel.address"),
            Self::Command(op) => match op {
                Op::Back => cadrega_i18n::t("common.back"), Op::Forward => cadrega_i18n::t("shell.panel.forward"), Op::Reload => cadrega_i18n::t("shell.panel.reload"),
                Op::Take => cadrega_i18n::t("shell.panel.takeControl"), Op::Release => cadrega_i18n::t("shell.panel.release"),
                Op::Close => cadrega_i18n::t("shell.panel.closeTabOnMini"), Op::Navigate => cadrega_i18n::t("shell.panel.go"),
            }
        }
    }
}

impl Shell {
    fn remote_browser_button(&self, aim: &Aim, button: Button, content: AnyElement, wide: bool, cx: &mut Context<Self>) -> AnyElement {
        use crate::accessibility::{Node, Role};
        let name = button.name();
        let id = aim.control_id(name);
        let expected = aim.clone();
        if self.accessibility.wanted() {
            self.accessibility.node(Node::new(id.clone(), Role::Button, button.label()).parent("header")
                .on_press(move |this: &mut Shell, window, cx| this.remote_browser_press(&expected, button, window, cx)));
        }
        let expected = aim.clone();
        div().id(SharedString::from(id.clone())).occlude().cursor_pointer().min_w_0()
            .h(px(24.)).px(px(6.)).flex().items_center().rounded(px(6.))
            .when(wide, |d| d.flex_1().overflow_hidden()).hover(|s| s.bg(self.theme.panel.address_selection))
            .child(content)
            .child(crate::sidebar::placed(&self.sidebar.placed, &format!("browser.{name}")))
            .child(self.accessibility.bounds(id))
            .on_click(cx.listener(move |this, _, window, cx| this.remote_browser_press(&expected,button,window,cx)))
            .into_any_element()
    }

    fn remote_browser_press(&mut self, aim:&Aim, button:Button, window:&mut Window, cx:&mut Context<Self>) {
        if self.front_tab().as_deref() != Some(&aim.surface) || self.pano_showing() || self.modal() ||
            self.switch.is_some() || self.pending_chat().is_some() ||
            self.browser_aim(&self.current,&aim.surface).as_ref() != Some(aim) { return self.stale_panel_request(cx); }
        match button {
            Button::Address => self.edit_remote_address(aim, window, cx),
            Button::Command(op) => self.remote_browser_command(aim,op,None,cx),
        }
    }

    fn edit_remote_address(&mut self, aim: &Aim, window: &mut Window, cx: &mut Context<Self>) {
        let Some(watch) = self.browser_watch(&aim.owner) else {return};
        if !watch.state(&aim.id).is_some_and(PageState::ours) {return;}
        let url = watch.rows(aim.owner.id()).iter().find(|r| r.id == aim.id).and_then(|r| r.url.as_deref()).unwrap_or_default().to_owned();
        let ink = &self.theme.panel;
        let style = FieldStyle {text:ink.address_text,placeholder:ink.address_placeholder,caret:ink.address_text,selection:ink.address_selection,size:14.};
        let field = cx.new(|cx| TextField::new(cadrega_i18n::t("shell.panel.address"),style,cx));
        field.update(cx,|field,cx| field.set_text(url,cx));
        let expected = aim.clone();
        cx.subscribe_in(&field,window,move |this,field,event:&FieldEvent,window,cx| {
            if !matches!(event,FieldEvent::Submit(_) | FieldEvent::Cancel) {return;}
            if !this.computers.browser.address.as_ref().is_some_and(|(a,f)| a == &expected && f == field) {return;}
            this.computers.browser.address = None;
            if this.browser_aim(&this.current,&expected.surface).as_ref() != Some(&expected) {
                return this.stale_panel_request(cx);
            }
            if let FieldEvent::Submit(text) = event && let Some(url) = super::browser::address(text) {
                this.remote_browser_command(&expected,Op::Navigate,Some(url),cx);
            }
            if this.browser_input_aim(&expected.surface).is_some() {
                this.press_keyboard(Some(&expected.surface));
                window.focus(&this.surface_focus);
            } else {window.focus(&this.focus);}
            cx.notify();
        }).detach();
        if let Some(old) = self.surfaces.focused.clone() { self.surfaces.finish_composition(&self.helper,&old); }
        self.computers.browser.take = None;
        self.keyboard.choose_root(self.current.text());
        self.settle_keyboard();
        window.focus(&field.read(cx).focus_handle(cx));
        self.computers.browser.address = Some((aim.clone(),field));
        cx.notify();
    }

    pub(super) fn remote_browser_bar(&self,front:&Front,page:&str,body:Rect,dx:f32,opacity:f32,cx:&mut Context<Self>) -> AnyElement {
        let aim = self.browser_aim(front,page);
        let tab = crate::remote_tab::RemoteTab::for_owner(front,page);
        let row = tab.as_ref().and_then(|tab| self.browser_rows(&tab.owner).iter().find(|r| matches!(&tab.kind,crate::remote_tab::Kind::Browser(id) if *id == r.id)));
        let url = row.and_then(|r|r.url.as_deref()).unwrap_or_default();
        let state = aim.as_ref().and_then(|a| self.browser_watch(&a.owner)?.state(&a.id));
        let ours = state.is_some_and(PageState::ours);
        let usable = aim.as_ref().filter(|_| opacity >= crate::pano::POINTER_OPACITY && !self.pano_showing() && !self.modal() && self.switch.is_none());
        let mut tools = div().flex().items_center().gap(px(2.)).h(px(28.));
        for (op, icon, available) in [(Op::Back,"back",state.is_some_and(|s|s.back)),(Op::Forward,"forward",state.is_some_and(|s|s.forward)),(Op::Reload,"reload",true)] {
            let glyph = crate::kit::assets::icon(icon).size(px(15.)).into_any_element();
            tools = tools.child(if let Some(a) = usable.filter(|_| ours && available) {
                self.remote_browser_button(a,Button::Command(op),glyph,false,cx)
            } else {div().px(px(6.)).opacity(0.35).child(glyph).into_any_element()});
        }
        let readout = div().truncate().child(url.to_string()).into_any_element();
        let field = self.computers.browser.address.as_ref().filter(|(a,_)| Some(a) == usable && ours);
        tools = tools.child(if let Some((_,field)) = field {div().flex_1().min_w_0().child(field.clone()).into_any_element()}
            else if let Some(a) = usable.filter(|_| ours) {self.remote_browser_button(a,Button::Address,readout,true,cx)}
            else {readout});
        let mut status = match state.map(|s|&s.holder) {
            Some(Holder::Agent) | None => cadrega_i18n::t("shell.panel.viewing").to_owned(),
            Some(Holder::Local) => cadrega_i18n::t("shell.panel.controlledOnTheChatsComputer").to_owned(),
            Some(Holder::Remote { .. }) if ours => cadrega_i18n::t("shell.panel.youControlThisPage").to_owned(),
            Some(Holder::Remote {..}) => cadrega_i18n::t("shell.panel.controlledByAnotherWindow").to_owned(),
        };
        if state.is_some_and(|s|s.agent_waiting) {status.push_str(cadrega_i18n::t("shell.panel.agentWaiting"));}
        // Its two lines are the row's whole height (browser.rs `NAV`: 28 and what is left).
        let mut hold = div().flex().items_center().gap(px(6.)).h(px(super::browser::NAV - 28.)).child(div().flex_1().truncate().child(status));
        if let Some(a) = usable && (ours || state.is_some_and(|s|matches!(s.holder,Holder::Agent))) {
            let action = Button::Command(if ours {Op::Release} else {Op::Take});
            hold = hold.child(self.remote_browser_button(a,action,div().child(action.label()).into_any_element(),false,cx));
        }
        // On the panel's own ground, as the local browser's row (browser.rs): its page is placed
        // under the row only, and nothing else paints the row's strip in any state of the page.
        div().absolute().left(px(body.x+dx)).top(px(body.y)).w(px(body.w)).h(px(super::browser::NAV))
            .bg(self.theme.panel.page_ground)
            .px(px(6.)).overflow_hidden().flex().flex_col().text_size(px(12.)).text_color(self.theme.text)
            .opacity(opacity).child(tools).child(hold).into_any_element()
    }
}
