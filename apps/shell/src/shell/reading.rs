//! What a screen reader reads of the window, apart from the sidebar's own (sidebar/reading.rs)
//! (docs/shell.md, "Accessibility"): the titlebar's tools, the Bots' rail, the chat's header,
//! the chat's page and its panel, a window-wide layer, the Panoramica. Registered each frame
//! with the accessibility module; what flex places is found where it recorded its bounds.
use super::{SETTINGS, Shell};
use crate::accessibility::{Node, Region, Role};
use crate::model::{CHAT_TAB, Panel};
use crate::motion::Rect;
use crate::sidebar::Event;
use cadrega_sidebar::{bot_status, bot_unread};
use gpui::{Context, Window};

/// The strip's chips, as (tab, title): the chat as a tab in a full panel, then each tab.
pub(crate) fn chips(panel: &Panel) -> Vec<(String, String)> {
    let mut chips = Vec::new();
    if panel.full {
        chips.push((CHAT_TAB.to_string(), cadrega_i18n::t("shell.menu.chat").into()));
    }
    chips.extend(panel.tabs.iter().map(|t| (t.id.clone(), crate::panel::tab_title(t))));
    chips
}

/// A tab of the strip, to a screen reader: the key its chip records its bounds by.
pub(crate) fn strip_tab(tab: &str) -> String {
    format!("strip.tab:{tab}")
}

/// A press that says what the chrome's click says.
fn says(event: Event) -> impl Fn(&mut Shell, &mut Window, &mut Context<Shell>) + 'static {
    move |shell, _, cx| {
        shell.sidebar_event(event.clone(), cx)
    }
}

impl Shell {
    /// This frame's elements, in the order the person reads the window. A window-wide layer
    /// alone while it has the window. Else the titlebar's tools, the rail, then the chat in
    /// front and its panel as they sit, left to right: its header, its page, the panel's tabs
    /// and the page of the one in front. In the Panoramica the pages are scaled pictures, so
    /// its windows read as buttons that bring each home.
    pub(super) fn accessible(&self, pano: &[crate::pano::Laid], workspace: Rect) {
        let ax = &self.accessibility;
        if self.overlay.is_some() {
            return ax.modal(self.bot_overlay_page());
        }
        if self.settings.is_some() {
            return ax.modal(SETTINGS);
        }
        // Rows and buttons record where they were drawn in the sidebar's map.
        ax.frames_from(&self.sidebar.placed);
        let (frame, panel) = self.frame_for(&self.current);
        let regions = frame.regions();
        self.titlebar_accessible();
        if frame.rail {
            self.rail_accessible(regions.rail);
        }

        let title = |tab: &str| chips(&panel).into_iter().find(|(id, _)| id == tab).map_or_else(String::new, |(_, title)| title);
        if !pano.is_empty() {
            let conversation = self.conversation_row(&self.current);
            ax.node(Node::new("pano", Role::Group, cadrega_i18n::t("shell.menu.overview")).frame(workspace));
            for crate::pano::Laid { rect, id: tab, .. } in pano {
                let label = if tab == CHAT_TAB { conversation.map_or_else(|| cadrega_i18n::t("shell.sidebar.newChatTitle").into(), |c| c.title.clone()) } else { title(tab) };
                let front = self.current.clone();
                let label = match self.paired_header_words(&front) {
                    Some((title,mac)) if tab == CHAT_TAB => format!("{title} · {mac}"),
                    Some((_,mac)) => format!("{label} · {mac}"),
                    None => label,
                };
                let choose = tab.clone();
                let media = self.tab_target(&front,&choose);
                let control = media.as_ref().map_or_else(|| format!("pano.window:{tab}"), |t| t.control_id("pano.window"));
                ax.node(Node::new(control, Role::Button, label).parent("pano").frame(*rect).on_press(move |this: &mut Shell, _, cx| {
                    if media.is_some() && this.tab_target(&front,&choose) != media { return; }
                    if this.current == front && this.pano_is_open() { this.close_pano_to(Some(choose.clone()), false, cx) }
                }));
            }
            return;
        }

        // The header over the chat's column, or over the whole workspace in a full panel.
        let column = if panel.open && panel.full { regions.workspace } else { regions.chat.unwrap_or(regions.workspace) };
        self.header_accessible(Rect { y: 0., h: crate::layout::HEADER, ..column }, &panel);
        if let Some(target) = self.remote_target(&self.current) {
            for control in crate::panel::controls::controls(&panel, self.panel_caps(&self.current, &panel)) {
                let (front, expected, change) = (self.current.clone(), target.clone(), control.change);
                ax.node(Node::new(target.control_id(control.id), Role::Button, control.label).parent("header")
                    .on_press(move |this: &mut Shell, window, cx| this.panel_press(&front, Some(&expected), change.clone(), control.id, window, cx)));
            }
        }

        let chat = self.column_surface(&self.current);
        let column_first = regions.chat.is_some() && !(panel.open && panel.swapped);
        // The native timeline reads before the composer under it (timeline/access/, marked).
        if column_first {
            self.timeline_slot();
            ax.surface(&chat);
        }
        if let Some(strip) = regions.strip.filter(|_| panel.open) {
            let group = format!("strip:{}", self.current);
            ax.node(Node::new(group.clone(), Role::TabGroup, cadrega_i18n::t("shell.header.tabs")).frame(strip));
            // The Media strip's actual controls were published above. Local tabs have individual chips.
            for (tab, label) in chips(&panel).into_iter().filter(|(id, _)| self.current.local().is_some() && !id.starts_with(crate::remote_tab::PREFIX)) {
                let select = tab.clone();
                let front = panel.active.as_deref() == Some(tab.as_str());
                ax.node(Node::new(strip_tab(&tab), Role::Tab, label).parent(group.clone()).selected(front)
                    .on_press(move |this: &mut Shell, _, cx| this.select_tab(&select, cx)));
            }
            for tab in &panel.tabs {
                if let Some(drawn) = self.tab_target(&self.current,&tab.id) {
                    if crate::remote_tab::RemoteTab::for_owner(&self.current,&tab.id).is_some_and(|t| matches!(t.kind,crate::remote_tab::Kind::Job(_))) {
                        let target = drawn.clone();
                        ax.node(Node::new(target.control_id("job-front"),Role::Button,cadrega_i18n::tf("shell.header.bringToFront", &[("value", &(tab.title).to_string())]))
                            .parent(group.clone()).frame(strip).on_press(move |this:&mut Shell,_,cx| this.bring_job_front(&target,cx)));
                    }
                    ax.node(Node::new(drawn.control_id("panel-tab"),Role::Tab,crate::panel::tab_title(tab)).parent(group.clone())
                        .selected(panel.active.as_ref()==Some(&tab.id)).on_press(move |this:&mut Shell,_,cx| this.remote_strip_tab(&drawn,cx)));
                }
            }
            match panel.active.as_deref() {
                Some(CHAT_TAB) => {
                    self.timeline_slot();
                    ax.surface(&chat)
                }
                Some(tab) => {
                    if let Some(id) = Self::tab_page_name(&self.current, tab) { ax.surface(&id); }
                }
                None => {}
            }
        }
        if !column_first && !(self.current.paired().is_some() && panel.open && panel.full && panel.active.as_deref() != Some(CHAT_TAB)) {
            self.timeline_slot();
            ax.surface(&chat);
        }
    }

    /// The titlebar's buttons, where titlebar.rs draws them.
    fn titlebar_accessible(&self) {
        use crate::titlebar::{TOOL, row};
        let Some(row) = row(self.frame) else { return };
        for tool in row.buttons {
            let rect = Rect { x: tool.left, y: tool.top, w: TOOL, h: TOOL };
            self.accessibility.node(Node::new(tool.id, Role::Button, tool.label).region(Region::Titlebar).frame(rect).on_press(says(tool.says)));
        }
    }

    /// The Bots in the rail, those it has room for (the others are in its "⋯").
    fn rail_accessible(&self, rect: Rect) {
        let Some(model) = self.model.as_ref() else { return };
        let conversations = model.state.conversations.as_slice();
        let pinned = model.sidebar.as_ref().map(|s| s.pinned.as_slice()).unwrap_or_default();
        let ax = &self.accessibility;
        ax.node(Node::new("rail", Role::List, "Bot").region(Region::Sidebar).frame(rect));
        for bot in crate::rail::listed(conversations, pinned, self.paired_entries(), &self.sidebar.computers) {
            let selected = self.current.chat() == Some(&bot.key);
            let chats = bot.entry.map_or(conversations, |entry| entry.rows.as_slice());
            let mut status = if bot.confirmed { bot_status(bot.chat, chats) } else { cadrega_i18n::t("shell.sidebar.lastRead").into() };
            if bot.confirmed && bot_unread(bot.chat, if selected { bot.key.id() } else { "" }) {
                status = if status.is_empty() { cadrega_i18n::t("shell.sidebar.unread").into() } else { cadrega_i18n::tf("shell.sidebar.unreadStatus", &[("status", &(status).to_string())]) };
            }
            let row = Node::new(format!("rail:{}", bot.key.text()), Role::Button, bot.label())
                .region(Region::Sidebar).parent("rail").selected(selected);
            let row = if bot.confirmed { row.on_press(says(bot.open())) } else { row };
            ax.node(if status.is_empty() { row } else { row.value(status) });
        }
    }

    /// The chat's header: its title, its "⋯", the summary's switch and, while the panel is
    /// closed, the tabs' box; on the new chat's page, New Chat and Immagini.
    fn header_accessible(&self, rect: Rect, panel: &Panel) {
        let ax = &self.accessibility;
        let conversation = self.conversation_row(&self.current);
        ax.node(Node::new("header", Role::Group, cadrega_i18n::t("shell.menu.chat")).frame(rect));
        // A paired Computer's chat: its title and its Computer's name, as its header draws them,
        // and no action (paired.rs `paired_header`); never this Mac's new chat's buttons.
        if !self.is_bot(&self.current) && let Some((title, computer)) = self.paired_header_words(&self.current) {
            ax.node(Node::new("hd-title", Role::Text, title).parent("header").frame(rect).value(computer));
            return;
        }
        let Some(c) = conversation else {
            let (imagine, artifacts) = (self.sidebar.imagine, self.sidebar.artifacts);
            ax.node(Node::new("hd-new", Role::Button, cadrega_i18n::t("shell.sidebar.newChatTitle")).parent("header").selected(!imagine && !artifacts).on_press(says(Event::NewChat(None))));
            ax.node(Node::new("hd-imagine", Role::Button, cadrega_i18n::t("shell.menu.images")).parent("header").selected(imagine).on_press(says(Event::Imagine)));
            ax.node(Node::new("hd-artifacts", Role::Button, cadrega_i18n::t("shell.menu.artifacts")).parent("header").selected(artifacts).on_press(says(Event::Artifacts)));
            return;
        };
        let title = if c.bot.is_some() { crate::sidebar::bots::name(c) } else { c.title.clone() };
        ax.node(Node::new("hd-title", Role::Text, title).parent("header").frame(rect));
        if c.bot.is_none() {
            let id = c.id.clone();
            ax.node(Node::new("chat-menu", Role::Button, cadrega_i18n::t("shell.header.chatOptions")).parent("header").on_press(move |this: &mut Shell, window, cx| this.open_chat_menu(&id, window, cx)));
            let on = if crate::front::Front::here(&c.id).is_some_and(|f| self.summary_switch_on(&f)) { "on" } else { "off" };
            ax.node(Node::new("hd-activity", Role::Button, cadrega_i18n::t("shell.sidebar.activity")).parent("header").value(on).on_press(|this: &mut Shell, _, cx| this.press_summary(cx)));
            if !panel.open {
                // One empty new tab at most behind its "+": showing them is opening one.
                let (count, empty) = (crate::header::tab_count(panel), panel.tabs.is_empty());
                let front = self.current.clone();
                let tabs = Node::new("hd-tabs", Role::Button, cadrega_i18n::t("shell.header.showTabs")).parent("header").on_press(move |this: &mut Shell, window, cx| {
                    use crate::remote_tab::Change;
                    this.panel_press(&front, None, if empty { Change::Choose } else { Change::Open }, "hd-tabs", window, cx);
                });
                ax.node(match count {
                    Some(count) => tabs.value(cadrega_i18n::tf("shell.remote.tabs", &[("count", &(count).to_string())])),
                    None => tabs,
                });
            }
        }
    }
}
