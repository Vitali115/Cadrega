//! The window's native chrome around the pages, in the order it is drawn: the rail, the
//! sidebar's card, the rounded surface's edge, the titlebar's tools, the chat's header; and
//! what closes an open menu. Each part is its module's (rail.rs, sidebar/, titlebar.rs,
//! header.rs); this is where they meet the window's frame.
//!
//! The popovers the chrome opens (menus, the tabs box's, cards, tips) close as the app's do
//! (CxMenu.tsx): on a choice, a press elsewhere, Escape, the window losing the focus; and here
//! also when what they hang from is gone or has moved, or the window around them has changed
//! (another chat, a switch, the panel opened or closed, the Panoramica: `Stage`).
use crate::layout::Regions;
use crate::model::Panel;
use crate::motion::Rect;
use crate::shell::Shell;
use crate::sidebar::Scene;
use cadrega_core_client::SidebarState;
use gpui::{AnyElement, Context, IntoElement, ParentElement, Styled, Window, canvas, div, px};
use cocoa::base::id;

impl Shell {
    /// The chrome in two layers: what lies under the timelines (the grounds, the sidebar, the
    /// rail), and what lies over them and over the top fade (veil.rs): the titlebar's tools, the
    /// chat's header and the dismissal of an open menu, since a chat's rows now go on under the
    /// header row in Normal-Full and Split (poses.rs).
    pub(crate) fn chrome(&mut self, regions: &Regions, homes: &[(crate::front::Front, Regions, Panel, f32, f32)], window: &mut Window, cx: &mut Context<Self>) -> (Vec<AnyElement>, Vec<AnyElement>) {
        let theme = self.theme.clone();
        let now = self.now();
        let frame = self.frame;
        // The sidebar's row lit: a chat of this Mac's (a paired Computer's chat lights none of them).
        let selected = self.current.here_chat().unwrap_or_default().to_string();
        // A chat an agent started that is no row (docs/orchestra.md): its nearest starter's
        // row stands for it in front, as a fork's original does for a folded family.
        let selected = match self.model.as_ref().filter(|m| m.state.conversation(&selected).is_some_and(|c| c.is_hidden_started())) {
            Some(m) => m.starters(&selected).find(|c| !c.is_hidden_started()).map_or(selected.clone(), |c| c.id.clone()),
            None => selected,
        };
        let mut out = Vec::new();
        // On a translucent window, the regions' own grounds under everything (glass).
        let front = homes.iter().find(|(chat, ..)| *chat == self.current);
        let browser = front.is_some_and(|(_, _, panel, ..)| {
            panel.open && panel.active.as_ref().and_then(|a| panel.tabs.iter().find(|t| t.id == *a)).is_some_and(|t| crate::shell::browser_page(t).is_some())
        });
        // While the chrome moves (chrome_motion.rs): the Bots' place `p` and the sidebar put
        // away `c` on their way; at rest, where the layout has them.
        let phase = frame.phase();
        let (p, c) = (phase.p, phase.c);
        out.extend(grounds(&frame, (p, c), front, browser, &theme));

        let card = self.chrome_card();
        if c < 1. {
            // In the rail layout the card runs under the titlebar, its sidebar from below it.
            let rect = if frame.chrome.is_some() { Rect { x: card.x, y: 0., w: card.width, h: card.height } } else { regions.sidebar };
            let scene = Scene {
                model: self.model.as_ref(),
                selected: &selected,
                connected: self.core.is_none() || self.model.as_ref().is_some_and(|m| m.state.is_bootstrapped()),
                rail: frame.rail,
                rect,
                card,
                now,
                accessibility: &self.accessibility,
                front: self.current.chat(),
                // The paired Computers, as the broker says them (by the field: the sidebar is drawn
                // mutably beside it).
                paired: self.broker.as_ref().map_or(self.staged_computers.entries(), |b| b.computers().entries()),
            };
            let t = std::time::Instant::now();
            let sidebar = self.sidebar.render(scene, &theme, window, cx);
            crate::sidebar::timing::built(t.elapsed(), 0);
            out.push(crate::sidebar::timing::timed(sidebar));
            // The Orchestra dropdown, open, shows what its chats say now.
            self.orchestra_sync(window, cx);
        } else {
            // Put away, the sidebar is not there to forget where the last frame drew things (it
            // does as it reads them, `Sidebar::render`): a control no longer drawn would keep its
            // place for ever, a tip or a menu over nothing with it (`popovers_follow`), and the
            // places would grow by one for every tab, chat and chapter seen.
            self.sidebar.placed.borrow_mut().clear();
        }
        if p > 0. {
            let empty = SidebarState::default();
            let (conversations, state) = match self.model.as_ref() {
                Some(m) => (m.state.conversations.as_slice(), m.sidebar.as_ref().unwrap_or(&empty)),
                None => (&[][..], &empty),
            };
            // Coming in from the window's edge as it fades in.
            let rect = Rect { x: -crate::layout::RAIL * (1. - p), y: crate::layout::HEADER, w: crate::layout::RAIL, h: frame.height - crate::layout::HEADER };
            let rect = if frame.chrome.is_some() { rect } else { regions.rail };
            let carried: Vec<String> = self.chrome_now.as_ref().map(|n| n.faces.iter().map(|f| f.id.clone()).collect()).unwrap_or_default();
            let scene = crate::rail::Scene { conversations, pinned: &state.pinned, front: self.current.chat(),
                paired: self.paired_entries(), view: &self.sidebar.computers, rect, opacity: p, carried: &carried };
            out.push(crate::rail::rail(scene, &theme, &self.sidebar.marks, &self.sidebar.placed, self.sidebar.menu.open_key(), self.sidebar.imagine && self.current == crate::front::Front::new_chat(), cx));
        }
        // The Bot section's text, and the faces in flight, over the card and the rail.
        out.extend(self.chrome_flights(&theme, window, cx));
        out.extend(crate::titlebar::outline(frame, &theme));
        let below = std::mem::take(&mut out);
        out.extend(crate::titlebar::tools(frame, &theme, &self.sidebar.placed, cx));

        // The chat's header over its column, or over the whole workspace in a full panel. Without
        // a core (a fixture) no chat is placed: the header goes over the workspace.
        let home = homes.iter().find(|(chat, ..)| *chat == self.current);
        let panel = home.map(|(_, _, panel, ..)| panel.clone()).unwrap_or_default();
        // Both header edges belong to the live column. Give the tools room
        // inside its flex layout, including while a long title is truncated.
        let inset = crate::titlebar::inset(phase, 20., panel.open && panel.swapped);
        let column = match home {
            Some((_, home, panel, dx, _)) => {
                let column = if panel.open && panel.full { home.workspace } else { home.chat.unwrap_or(home.workspace) };
                Rect { x: column.x + dx, ..column }
            }
            None => regions.chat.unwrap_or(regions.workspace),
        };
        // The title edited in place (header.rs) lasts while the header draws that chat's title and
        // its field has the keys; then the field the header draws in the title's place.
        self.title_rename_follows(window, cx);
        let rename = self.title_field(window, cx);
        // The panel's controls in the header, every owner's alike (panel/controls.rs).
        let actions = || crate::header::Actions::of(self, &self.current, &panel);
        let conversation = self.conversation_row(&self.current);
        // A paired Computer's chat: its title and its Computer, its panel's controls (paired.rs).
        let paired = self.paired_header(&self.current, column, [inset - 20., 0.], 1., false, Some(cx));
        let menu_open = self.sidebar.menu.is_open("chat-menu");
        // Over the whole workspace the strip takes the row, the chat its fixed tab at the left (panel/strip.rs);
        // in the Panoramica the chat is a window and the bar of chats takes it (panel/bar.rs).
        // On the way to the full view the header goes with its chat's page: laid out at the
        // width it had, its far side shown in the shrinking column.
        let shrinking = home.and_then(|(_, home, panel, dx, _)| home.chat_laid.zip(home.chat).map(|(laid, chat)| (laid, Rect { x: chat.x + dx, ..chat }, panel.swapped)));
        // While the Panoramica shows, opening or closing, the chat's header is drawn once, by its
        // window, from the first frame where this one was (`header::picture` in panel/bar.rs, or
        // the full view's chat tab glued to it, then landed in it, pano_morph.rs): never a frame
        // without it, never two. Here once the chat is home, where it is laid out.
        if let Some(header) = paired {
            if !panel.open || !panel.full || shrinking.is_some() { out.push(header); }
        } else if (!(panel.open && panel.full) || shrinking.is_some()) && !self.pano_showing() {
            let all = self.conversation_rows(&self.current);
            let pill = self.bot_pill();
            match shrinking {
                Some((laid, chat, swapped)) => {
                    let inner = Rect { x: if swapped { 0. } else { chat.w - laid }, y: 0., w: laid, h: chat.h };
                    let header = crate::header::header(inner, &self.current, conversation, all, pill, self.sidebar.imagine, self.sidebar.artifacts, &panel, inset, &theme, &self.sidebar.placed, menu_open, rename, actions(), cx);
                    out.push(div().absolute().left(px(chat.x)).top_0().w(px(chat.w)).h(px(crate::layout::HEADER)).overflow_hidden().child(header).into_any_element());
                }
                None => out.push(crate::header::header(column, &self.current, conversation, all, pill, self.sidebar.imagine, self.sidebar.artifacts, &panel, inset, &theme, &self.sidebar.placed, menu_open, rename, actions(), cx)),
            }
            crate::motion::frame_log(|| format!("  header at {:.1} w {:.1}", column.x, column.w));
        }

        // An open menu closes on a press elsewhere in the window, and on Escape.
        if let Some(dismiss) = self.sidebar.menu.dismissal(cx) {
            out.push(canvas(|_, _, _| (), move |_, _, window, _| dismiss(window)).absolute().size_full().into_any_element());
        }
        (below, out)
    }

    /// Every popover of the chrome closed: the menus (the sidebar's kind, the browser's, the
    /// tabs box's), the cards, the tab's hover card, the tips.
    pub(crate) fn close_popovers(&mut self, cx: &mut Context<Self>) {
        self.omni_close(cx);
        self.close_menus(cx);
        self.close_preview(cx);
        self.tips.hide(cx);
    }

    /// The window's stage changed (the chat in front, a switch, its size, a panel, a layer): every
    /// popover closed but the notice of input a page did not take (tips.rs `hide_but_dropped`).
    pub(crate) fn close_popovers_for_stage(&mut self, cx: &mut Context<Self>) {
        self.omni_close(cx);
        self.close_menus(cx);
        self.close_preview(cx);
        self.tips.hide_but_dropped(cx);
    }

    /// The menus (the sidebar's kind, the browser's, the tabs box's) and the cards closed: also
    /// as the Riepilogo's card is pressed, as a press in the window closes them.
    pub(crate) fn close_menus(&mut self, cx: &mut Context<Self>) {
        if self.sidebar.menu.open_key().is_some() {
            self.sidebar.menu.close(cx);
            cx.notify();
        }
        self.close_panel_menu(cx);
        if self.panel.tabs_menu.is_open() {
            self.close_tabs_menu(cx);
        }
        self.sidebar.cards.remove(cx);
    }

    /// The window losing the focus closes them (CxMenu's `blur`).
    pub(crate) fn install_popovers(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        cx.observe_window_activation(window, |shell, window, cx| {
            if !window.is_window_active() {
                // ⌘ let go in another app (⌘-Tab) never reaches this window.
                shell.command.reset();
                shell.close_popovers(cx);
            } else {
                // A Collaudo the person turned to (a click, ⌘-Tab) is theirs (collaudo.rs).
                crate::app::person_took_over(cx);
            }
        })
        .detach();
    }

    /// Escape: the tabs box's menu closes and takes it; a card or a tip goes, and the key goes
    /// on. The other menus hear it themselves (sidebar/menu.rs, panel/menu.rs).
    pub(crate) fn popovers_escape(&mut self, cx: &mut Context<Self>) -> bool {
        self.sidebar.cards.remove(cx);
        self.tips.hide(cx);
        if self.panel.tabs_menu.is_open() {
            self.close_tabs_menu(cx);
            return true;
        }
        false
    }

    /// Once a frame is laid out: a popover whose control is no longer drawn, or is drawn
    /// elsewhere (the list scrolled, the header gone with the panel), closes, as CxMenu closes
    /// once its anchor is gone; it never stays where its control was.
    pub(crate) fn popovers_follow(&mut self, cx: &mut Context<Self>) {
        // A live sheet (the Orchestra dropdown) goes with its control while it is drawn: the
        // rows under it change place as the chats work.
        let live = self.sidebar.menu.live().is_some();
        if let Some((key, was)) = self.sidebar.menu.anchor().filter(|_| live) {
            let now = self.sidebar.placed.borrow().get(&key).copied();
            match now {
                None => {
                    self.sidebar.menu.close(cx);
                    cx.notify();
                }
                Some(now) if now != was => self.sidebar.menu.reshape_later(now, cx),
                Some(_) => {}
            }
        }
        let moved = {
            let placed = self.sidebar.placed.borrow();
            move |anchor: Option<(String, gpui::Bounds<gpui::Pixels>)>| left_its_place(&placed, anchor)
        };
        let (menu, tabs, card, tip) = (moved(self.sidebar.menu.anchor().filter(|_| !live)), moved(self.panel.tabs_menu.anchor()), moved(self.sidebar.cards.anchor()), moved(self.tips.shown_at()));
        drop(moved);
        if menu {
            self.sidebar.menu.close(cx);
            cx.notify();
        }
        if tabs {
            self.close_tabs_menu(cx);
        }
        if card {
            self.sidebar.cards.remove(cx);
        }
        if tip {
            self.tips.hide(cx);
        }
    }
}

/// Whether a popover's control, drawn under its key at `was` when the popover opened, is gone from
/// what was drawn last or drawn elsewhere, more than half a point away.
pub(crate) fn left_its_place(placed: &std::collections::HashMap<String, gpui::Bounds<gpui::Pixels>>, anchor: Option<(String, gpui::Bounds<gpui::Pixels>)>) -> bool {
    anchor.is_some_and(|(key, was)| {
        placed.get(&key).is_none_or(|now| (f32::from(now.origin.x - was.origin.x)).abs() > 0.5 || (f32::from(now.origin.y - was.origin.y)).abs() > 0.5)
    })
}

/// The window's grounds on a translucent window (chrome.css: `body.is-translucent`): the
/// page stops painting behind everything, so each region paints its own over the window's
/// material. The chrome's layer (`#shell::before`) is the frame round the main column, the
/// rail's colour, at the sidebar's glass when it has glass; the main column (`.cc-main`) is
/// cut out of it and paints its own: the chat's column (`#agents`) and the panel
/// (`#tools-panel`), solid or at their glass. The pages paint their own grounds under what
/// they show (surfaces.css), so here only what is native over the column is painted: the
/// chat's header row in the sidebar layout, the strip's row, and a page's browser row.
pub(crate) fn grounds(frame: &crate::layout::Frame, (p, c): (f32, f32), home: Option<&(crate::front::Front, Regions, Panel, f32, f32)>, browser: bool, theme: &crate::kit::Theme) -> Option<AnyElement> {
    use crate::layout::{EDGE, HEADER, RAIL};
    use gpui::{ParentElement, div, px};
    let glass = theme.glass;
    if !glass.translucent {
        return None;
    }
    let (w, h) = (frame.width, frame.height);
    let sidebar = frame.sidebar_width();
    // The main column's hole, as chromeMotion.ts cuts it at `p` and `c`.
    let hole = Rect { x: sidebar * (1. - c) + RAIL * p, y: HEADER * p, w: 0., h: 0. };
    let hole = Rect { w: (w - EDGE * p - hole.x).max(0.), h: (h - EDGE - hole.y).max(0.), ..hole };
    let chrome = match glass.sidebar {
        Some(fill) => theme.chrome.rail.opacity(fill),
        None => theme.chrome.rail,
    };
    let rect = |r: Rect, color: gpui::Hsla| div().absolute().left(px(r.x)).top(px(r.y)).w(px(r.w.max(0.))).h(px(r.h.max(0.))).bg(color);
    let mut layer = div().absolute().left_0().top_0().size_full();
    for band in [
        Rect { x: 0., y: 0., w, h: hole.y },
        Rect { x: 0., y: hole.y, w: hole.x, h: hole.h },
        Rect { x: hole.x + hole.w, y: hole.y, w: w - hole.x - hole.w, h: hole.h },
        Rect { x: 0., y: hole.y + hole.h, w, h: h - hole.y - hole.h },
    ] {
        layer = layer.child(rect(band, chrome));
    }
    let main = |fill: Option<f32>| match fill {
        Some(fill) => theme.bg.opacity(fill),
        None => theme.main,
    };
    if let Some((_, regions, panel, dx, _)) = home {
        let shift = |r: Rect| Rect { x: r.x + dx, ..r };
        // The chat's header row is the column's own in the sidebar layout; in the rail layout
        // the titlebar's row is the chrome's.
        if p < 1. && (!(panel.open && panel.full) || regions.chat_laid.is_some()) {
            if let Some(chat) = regions.chat {
                layer = layer.child(rect(shift(Rect { y: hole.y, h: HEADER - hole.y, ..chat }), main(glass.center)));
            }
        }
        // Open, or on its way open (closing it shows no strip).
        if let Some(strip) = regions.strip {
            // The panel's ground: its glass, or solid; in the rail layout a solid panel leaves
            // the titlebar's row to the chrome (chrome.css).
            let ground = match glass.panels {
                Some(fill) => Some(theme.bg.opacity(fill)),
                None if p >= 1. => None,
                None => Some(theme.main),
            };
            if let Some(ground) = ground {
                let edge = regions.edge.map_or(strip, |e| Rect { x: strip.x.min(e.x), w: strip.w + e.w, ..strip });
                let edge = if glass.panels.is_some() { edge } else { Rect { y: hole.y, h: HEADER - hole.y, ..edge } };
                layer = layer.child(rect(shift(edge), ground));
            }
            if let (true, Some(body)) = (browser, regions.body) {
                let ground = glass.panels.map_or(theme.panel_ground, |fill| theme.bg.opacity(fill));
                layer = layer.child(rect(shift(Rect { h: crate::panel::browser::NAV, ..body }), ground));
            }
        }
    }
    Some(layer.into_any_element())
}

impl Shell {
    /// The window clear with the system's material behind it while some region has glass,
    /// opaque otherwise (glass.rs). Asked again every frame until the window is so: the change
    /// is made between frames, as the renderer's layer changes with it. Not before the core's
    /// appearance is known: the window stays as it opened rather than flash clear.
    pub(crate) fn dress_window(&mut self, view: id, window: &mut Window) {
        let translucent = self.theme.glass.translucent;
        if view.is_null() || !self.model.as_ref().is_some_and(|m| m.state.is_bootstrapped()) && self.core.is_some() {
            return;
        }
        if crate::glass::is_clear(view) == translucent {
            return;
        }
        let view = view as usize;
        window.on_next_frame(move |window, _| {
            window.set_background_appearance(if translucent { gpui::WindowBackgroundAppearance::Transparent } else { gpui::WindowBackgroundAppearance::Opaque });
            crate::glass::window(view as id, translucent);
            window.refresh();
        });
    }

    /// Opens one of the chrome's popovers as if the pointer had asked, for `--open` checks:
    /// `card` (the first chat's hover card), `view-menu`, `project-menu`, `chat-menu`.
    pub(crate) fn chrome_check(&mut self, what: &str, window: &mut Window, cx: &mut Context<Self>) {
        let keys: Vec<String> = self.sidebar.placed.borrow().keys().cloned().collect();
        let first = |prefix: &str| keys.iter().filter(|k| k.starts_with(prefix)).min().cloned();
        if crate::switches::shell_debug().is_some() {
            eprintln!("check {what}: {} places, first chat {:?}", keys.len(), first("chat:"));
        }
        match what {
            "card" => {
                if let Some(id) = first("chat:").and_then(|k| k.strip_prefix("chat:").map(str::to_string)) {
                    self.show_card(crate::sidebar::cards::Card::Chat(id), window, cx);
                }
            }
            "view-menu" => self.open_view_menu(window, cx),
            // The strip's summary switch, with a tab other than the chat in front (panel/activity.rs).
            "activity" => self.toggle_summary(cx),
            // The first Bot's "⋯" in the sidebar.
            "bot-menu" => {
                let Some(model) = self.model.as_ref() else { return };
                let pinned = model.sidebar.as_ref().map(|s| s.pinned.clone()).unwrap_or_default();
                let Some(id) = cadrega_sidebar::ordered_bots(&model.state.conversations, &pinned).1.first().map(|c| c.id.clone()) else { return };
                self.open_bot_menu(&id, window, cx);
            }
            "project-menu" => {
                let Some(key) = first("project-menu:") else { return };
                let cwd = key.trim_start_matches("project-menu:").to_string();
                self.open_project_menu(&key, &cwd, window, cx);
            }
            "chat-menu" => {
                // The chat in front's, or the first one's.
                let front = self.current.here_chat().map(str::to_string);
                let Some(id) = front.or_else(|| first("chat:").and_then(|k| k.strip_prefix("chat:").map(str::to_string))) else { return };
                let Some(chat) = crate::front::Front::here(&id) else { return };
                // In front at once, as any other way brings a chat (`set_current`).
                if chat != self.current {
                    self.set_current(chat, cx);
                }
                cx.notify();
                // Its header draws first, then its title is where the menu opens.
                cx.spawn_in(window, async move |this, cx| {
                    cx.background_executor().timer(std::time::Duration::from_millis(300)).await;
                    let _ = this.update_in(cx, |shell, window, cx| shell.open_chat_menu(&id, window, cx));
                })
                .detach();
            }
            _ => {}
        }
    }
}
