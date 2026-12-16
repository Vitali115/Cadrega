//! The sidebar as a screen reader reads it (docs/shell.md, "Accessibility"): what `render`
//! draws, from the same lists and the same groups' shapes, in the order it is drawn. Each
//! element is registered under the key its drawing records its bounds by (`placed`), so its
//! frame is where layout put it, and pressing it says the `Event` a click says: what merged.rs
//! offers, the same as the pointer (a paired Computer's row by its key, a folder by its offers).
use super::merged::{self, Item};
use super::rows::Ctx;
use super::{Event, Frame, Scene, Sidebar};
use crate::accessibility::{Node, Region, Role};
use crate::shell::Shell;
use cadrega_sidebar::{Row, Variant, row};
use gpui::{Context, Window};

/// A press that says what the sidebar's click says.
fn says(event: Event) -> impl Fn(&mut Shell, &mut Window, &mut Context<Shell>) + 'static {
    move |shell, _, cx| {
        shell.sidebar_event(event.clone(), cx)
    }
}

fn node(key: impl Into<String>, role: Role, label: impl Into<String>) -> Node<Shell> {
    Node::new(key, role, label).region(Region::Sidebar)
}

/// A chat's row: its title, and what its row shows of its state.
fn chat(item: Item, variant: Variant, x: &Ctx, parent: &str) -> Vec<Node<Shell>> {
    said(x.row(item, variant), item, x, parent, Said::Chat)
}

/// What a row is in Projects' deck, for what it says beyond its own state.
enum Said {
    Chat,
    /// A family's original: how many of its forks are still in the deck.
    Original { hidden: usize },
    Fork,
}

/// What a row says: its title, its state, a family's forks, a fork's age, the Computer it is on.
/// The row, then its menu's button when it has one («Opzioni della chat», what its «⋯» and its
/// right click open).
fn said(r: Row, item: Item, x: &Ctx, parent: &str, level: Said) -> Vec<Node<Shell>> {
    let Some(who) = x.whose(item, &r, &[]) else { return Vec::new() };
    let c = r.chat;
    let mut state: Vec<String> = r.status.as_ref().map(|s| s.label.to_string()).into_iter().collect();
    if r.pending {
        state.push(cadrega_i18n::t("shell.sidebar.pending").into());
    }
    state.extend(r.suffix.map(str::to_string));
    if let (Some(family), Said::Original { hidden }) = (r.family, &level) {
        state.push(cadrega_i18n::tf("shell.sidebar.forks", &[("value", &(family.forks).to_string()), ("second", &(if family.open { "shown" } else { "folded" }).to_string())]));
        if *hidden > 0 && !family.open {
            state.push(cadrega_i18n::tf("shell.sidebar.inTheDeck", &[("hidden", &(hidden).to_string())]));
        }
    }
    if matches!(level, Said::Fork) {
        state.push(cadrega_i18n::tf("shell.sidebar.fork", &[("value", &(r.age).to_string())]));
    }
    // Activity's row says its time as its group says it, as its second line draws it; «Per
    // dopo»'s, its note (or project) and its reminder.
    if r.variant == Variant::Grouped {
        match parent.strip_prefix("sb-group:").and_then(|group| super::later::second(group, item, r.project, x)) {
            Some(second) => state.extend([second.name, second.time.text]),
            None => {
                let source = &x.sources[item.on];
                let status = cadrega_sidebar::sidebar_status(c, &source.attention, source.held);
                state.push(r.project.to_string());
                state.push(cadrega_sidebar::activity_time(c, status, source.asked.get(c.id.as_str()), x.now).text);
            }
        }
    }
    // A saved chat's bookmark, where the row wears one (not «Per dopo»'s own rows).
    if let Some(due) = who.later.filter(|_| !parent.strip_prefix("sb-group:").is_some_and(super::later::is_group)) {
        state.push(super::later::sign_said(due).to_string());
    }
    if let Some(mark) = who.mark {
        state.push(mark.tip.clone());
    }
    let node = node(format!("chat:{}", who.key.text()), Role::Button, c.title.clone()).parent(parent).selected(r.active);
    let node = match who.offers.select.clone() {
        Some(select) => node.on_press(says(select)),
        None => node,
    };
    let mut out = vec![if state.is_empty() { node } else { node.value(state.join(", ")) }];
    if let Some(menu) = who.menu() {
        let (key, row) = (super::rows::row_menu_key(&who.key.text()), format!("chat:{}", who.key.text()));
        out.push(Node::<Shell>::new(key.clone(), Role::Button, cadrega_i18n::t("shell.sidebar.chatOptions")).region(Region::Sidebar).parent(parent).on_press(move |shell: &mut Shell, window, cx| shell.open_row_menu(&key, &row, &menu, window, cx)));
    }
    out
}

/// The Bot section as a screen reader reads it, each node under the key its drawing is placed by
/// (bots.rs `Names`), what the pointer can do there a reader can press: the list; its «←» to the
/// rail and its «+» (`plus`, pressed as the pointer presses it); each Bot, a tile before the rows,
/// named with its Computer when that is not this Mac (`Listed::label`), its row's second line and
/// «Unread» as its value, pressable while its Computer says it now, then its menu (a row's «⋯»,
/// a tile's right click) and a row's pin, which ask whom the pointer's ask (`Owner`); or, with
/// no Bot anywhere (`invite`), the invitation to make the first. The list, its parent the
/// caller's; what is in it.
fn bot_nodes(bots: &super::bots::Section, plus: &super::bots::Plus, invite: bool, front: Option<&crate::front::ChatKey>, model: Option<&crate::model::Model>) -> (Node<Shell>, Vec<Node<Shell>>) {
    use super::bots::{NEW_BOT, Names, Plus, Shape};
    use cadrega_core_client::BotsPlace;
    let create = || says(plus.create());
    let (section, label, add) = match plus {
        Plus::There(computer, name) => {
            let pin = computer.pin().map_or("", |p| p.as_str());
            let add = node(format!("bot-new:{pin}"), Role::Button, cadrega_i18n::tf("shell.sidebar.newBotOn", &[("name", &(name).to_string())])).on_press(create());
            (format!("sb-bots:{pin}"), format!("Bot · {name}"), add)
        }
        Plus::Here | Plus::Anywhere => ("sb-bots".to_string(), "Bot".to_string(), node(NEW_BOT, Role::Button, cadrega_i18n::t("shell.sidebar.newBot")).on_press(create())),
    };
    let mut inside = Vec::new();
    if !matches!(plus, Plus::There(..)) {
        inside.push(node("bots-left", Role::Button, cadrega_i18n::t("shell.sidebar.moveBotsToTheLeft")).on_press(says(Event::Arrange(cadrega_sidebar::SidebarOp::SetBots { bots: BotsPlace::Rail }))));
    }
    inside.push(add);
    for (bot, role) in bots.tiles.iter().map(|b| (b, Shape::Tile)).chain(bots.rows.iter().map(|b| (b, Shape::Row))) {
        let selected = front == Some(&bot.key);
        let mut status = bot.status(model);
        if bot.unread(selected) {
            status = if status.is_empty() { cadrega_i18n::t("shell.sidebar.unread").into() } else { cadrega_i18n::tf("shell.sidebar.unreadStatus", &[("status", &(status).to_string())]) };
        }
        let names = Names::of(&bot.key, role);
        let label = bot.label();
        let row = node(names.anchor.clone(), Role::Button, label.clone()).selected(selected);
        let row = if bot.confirmed { row.on_press(says(bot.open())) } else { row };
        inside.push(if status.is_empty() { row } else { row.value(status) });
        let Some(owner) = bot.owner() else { continue };
        let (menu, anchor) = (owner.clone(), names.more.clone());
        inside.push(node(names.more.clone(), Role::Button, cadrega_i18n::tf("shell.sidebar.optionsFor", &[("label", &(label).to_string())])).on_press(move |shell: &mut Shell, window, cx| menu.menu(&anchor, shell, window, cx)));
        if role == Shape::Row {
            inside.push(node(names.pin.clone(), Role::Button, cadrega_i18n::tf("shell.sidebar.pinLabel", &[("label", &(label).to_string())])).on_press(move |shell: &mut Shell, _, cx| owner.pin(shell, cx)));
        }
    }
    if invite {
        inside.push(node("bots-first", Role::Button, cadrega_i18n::t("shell.sidebar.createYourFirstBot")).on_press(create()));
    }
    let inside = inside.into_iter().map(|n| n.parent(section.clone())).collect();
    (node(section, Role::List, label), inside)
}

impl Sidebar {
    pub(crate) fn accessible(&self, scene: &Scene, x: &Ctx, lists: &[(Option<usize>, merged::List)], f: &Frame, show_all: bool) {
        let ax = scene.accessibility;
        ax.frames_from(&self.placed);
        ax.node(node("sidebar", Role::Group, cadrega_i18n::t("shell.sidebar.sidebar")).frame(scene.rect));
        let inside = |n: Node<Shell>| ax.node(n.parent("sidebar"));
        if !scene.rail {
            inside(node("sb-usage", Role::Button, cadrega_i18n::t("shell.menu.usage")).on_press(says(Event::Usage)));
            inside(node("sb-toggle", Role::Button, cadrega_i18n::t("shell.sidebar.hideSidebar")).on_press(says(Event::ToggleSidebar)));
        }
        inside(node("sb-new-chat", Role::Button, cadrega_i18n::t("shell.sidebar.newChatTitle")).selected(scene.selected.is_empty() && scene.front.is_none() && !self.imagine && !self.artifacts).on_press(says(Event::NewChat(None))));
        inside(node("sb-new-images", Role::Button, cadrega_i18n::t("shell.menu.images")).selected(self.imagine).on_press(says(Event::Imagine)));
        super::later::switch_nodes(ax, x.local, f.conversations, f.now);

        if super::later::by_project(&x.local.view) && crate::core::window().is_none() {
            inside(node("sb-add-project", Role::Button, cadrega_i18n::t("shell.sidebar.addProject")).on_press(says(Event::AddProject)));
        }
        let seen = |at: Option<f64>| crate::seen::last_seen(at, f.now);
        let when = |at: f64| crate::seen::last_when(at, f.now);
        for (part, list) in lists {
            // «Per computer»: each Computer a group, its header pressed as the pointer presses it.
            let parent = match part {
                None => "sidebar".to_string(),
                Some(on) => {
                    let source = &x.sources[*on];
                    let header = merged::header(source, f.this_mac, f.this_kind, f.view, list.count(), &seen, &when);
                    let who = source.pin().map_or_else(|| "here".to_string(), |pin| pin.to_string());
                    let section = format!("sb-computer:{who}");
                    inside(node(section.clone(), Role::List, header.name.clone()));
                    let value: Vec<String> = [source.computer.is_here().then(|| cadrega_i18n::t("shell.sidebar.thisMacLower").to_string()), header.detail.clone(), header.line.clone()].into_iter().flatten().collect();
                    ax.node(node(format!("computer:{who}"), Role::Button, header.name.clone()).parent(section.clone()).value(value.join(", ")).on_press(says(header.press.clone())));
                    let target = source.computer.clone();
                    let incarnation = source.entry.map(|entry| entry.incarnation.clone());
                    if source.entry.is_none_or(|entry| !crate::paired::retired(entry)) {
                        let intent = Event::Launch { computer: target.clone(), incarnation: incarnation.clone(), intent: crate::launcher::Intent::ComputerHeading };
                        ax.node(node(format!("new-computer:{who}"), Role::Button, cadrega_i18n::t("shell.sidebar.newChat")).parent(section.clone()).on_press(says(intent)));
                    }
                    let menu = format!("computer-menu:{who}");
                    ax.node(node(menu.clone(), Role::Button, cadrega_i18n::t("shell.sidebar.computerOptions")).parent(section.clone()).on_press(move |shell, window, cx| {
                        if target.pin().and_then(|pin| shell.paired_entry(pin)).map(|entry| &entry.incarnation) == incarnation.as_ref() {
                            shell.open_computer_menu(&menu, &target, window, cx);
                        }
                    }));
                    if !header.open {
                        for (key, line) in merged::catalog_notes(x.sources, *part) {
                            ax.node(node(key, Role::Text, line).parent(section.clone()));
                        }
                        continue;
                    }
                    section
                }
            };
            let sub = |n: Node<Shell>| ax.node(n.parent(parent.clone()));
            if !scene.rail {
                // The Bots as their section draws them: in the one list every Computer's together,
                // in a part of «Per computer» that Computer's.
                use super::bots::Plus;
                let source = part.map(|on| &x.sources[on]);
                let (bots, plus) = match source {
                    Some(source) => (super::bots::of_sources([source]), match source.entry {
                        Some(entry) => Plus::There(source.computer.clone(), entry.name.clone()),
                        None => Plus::Here,
                    }),
                    None => (super::bots::of_sources(x.sources), Plus::Anywhere),
                };
                let invite = super::bots::invites(&plus, f.conversations, f.entries);
                let (list, inside) = bot_nodes(&bots, &plus, invite, scene.front, scene.model);
                sub(list);
                for n in inside {
                    ax.node(n);
                }
            }
            if !list.pinned.is_empty() {
                let pinned = format!("sb-pinned{}", part.map_or(String::new(), |on| format!(":{on}")));
                sub(node(pinned.clone(), Role::List, cadrega_i18n::t("shell.sidebar.pinned")));
                for item in &list.pinned {
                    for n in chat(*item, Variant::Pinned, x, &pinned) {
                        ax.node(n);
                    }
                }
            }
            // Each group: its row, which folds it, then the chats it shows.
            for group in &list.groups {
                let shape = merged::shape(group, x.sources, x.local, x.front, self.pages.get(&group.key).copied().unwrap_or(0), show_all, part.is_none() && list.has_active);
                let offers = merged::group_offers(group, x.sources, shape.expanded);
                let section = format!("sb-group:{}", group.key);
                sub(node(section.clone(), Role::List, group.label.clone()));
                let state = if shape.expanded { cadrega_i18n::t("shell.sidebar.expanded") } else { cadrega_i18n::t("shell.sidebar.collapsed") };
                let mut value = cadrega_i18n::t_plural("shell.sidebar.chatCount", group.members().count() as i64, &[("value", state)]);
                if let Some(mark) = group.on.filter(|_| group.cwd.is_some()).and_then(|on| x.marks.get(on)).and_then(Option::as_ref) {
                    value = format!("{value}, {}", mark.tip);
                }
                ax.node(node(format!("group:{}", group.key), Role::Button, group.label.clone()).parent(section.clone()).value(value).on_press(says(offers.fold)));
                if let Some(new)=offers.new_chat {
                    ax.node(node(format!("new-project:{}",group.key),Role::Button,cadrega_i18n::t("shell.sidebar.newChat")).parent(section.clone()).on_press(says(new)));
                }
                if let Some((source, label)) = group.on.and_then(|on| x.relations.heading(&x.sources[on].computer, group.cwd.as_deref()?)) {
                    let anchor = format!("related:{}", group.key);
                    ax.node(node(anchor.clone(), Role::Button, label).parent(section.clone()).on_press(move |s, w, cx| {
                        s.project_counterparts(&anchor, &source, w, cx);
                    }));
                }
                let is_front = |i: &Item| x.front.is_some_and(|key| merged::is_key(x.sources, *i, key));
                if shape.expanded {
                    for &item in &shape.shown {
                        let Some(forks) = group.forks_of(item) else {
                            for n in chat(item, shape.variant, x, &section) {
                                ax.node(n);
                            }
                            continue;
                        };
                        // A family: its original, the control that shows its forks, and the forks
                        // out of its deck, as rows.rs `lines` draws them.
                        let rows = x.sources[item.on].rows(x.now);
                        let chats: Vec<&cadrega_core_client::Conversation> = forks.iter().map(|f| f.chat).collect();
                        let (head, deck) = super::rows::family_head(item.chat, &chats, shape.variant, &rows);
                        let open = head.family.is_some_and(|f| f.open);
                        let Some(who) = x.whose(item, &head, &[]) else { continue };
                        let toggle = who.offers.family.clone();
                        for n in said(head, item, x, &section, Said::Original { hidden: deck.hidden }) {
                            ax.node(n);
                        }
                        if let Some(toggle) = toggle {
                            ax.node(node(format!("tip:family:{}", super::rows::family_key(&who.key, item.chat)), Role::Button, if open { cadrega_i18n::t("shell.sidebar.hideForksAx") } else { cadrega_i18n::t("shell.sidebar.showForksAx") }).parent(section.clone()).on_press(says(toggle)));
                        }
                        for f in forks.iter().filter(|f| deck.out.iter().any(|o| o.id == f.chat.id)) {
                            for n in said(row(f.chat, shape.variant, &rows), *f, x, &section, Said::Fork) {
                                ax.node(n);
                            }
                        }
                    }
                } else if let Some(item) = group.members().find(|i| is_front(i)) {
                    // Folded, it still shows the chat in front (rows.rs).
                    for n in chat(item, shape.variant, x, &section) {
                        ax.node(n);
                    }
                }
            }
            for (key, line) in merged::catalog_notes(x.sources, *part) {
                sub(node(key, Role::Text, line));
            }
        }

        if !scene.rail {
            inside(node("sb-settings", Role::Button, cadrega_i18n::t("shell.sidebar.settings")).on_press(says(Event::Settings(""))));
            inside(node("sb-connect", Role::Button, "Connect").on_press(says(Event::Settings("connect"))));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::front::{ChatKey, Computer};
    use crate::sidebar::bots::tests::{bot, computers, local, pin};
    use crate::sidebar::bots::{Plus, listed, of_sources};
    use serde_json::json;

    type Said<'a> = (&'a str, &'a str, Option<&'a str>, Option<&'a str>, bool, bool);

    #[test]
    fn the_one_section_reads_every_computers_bots_and_what_the_pointer_can_do_with_them() {
        let here = local(&[bot("l1", "Uno", 3., false), bot("l2", "Due", 2., false)]);
        let mut said_once = bot("a1", "Segretario2", 9., false);
        said_once["preview"] = json!({ "text": "Ciao", "at": 9 });
        said_once["outcome"] = json!(2);
        said_once["seen"] = json!(1);
        let k = computers(&[('A', "Mac-mini", true, vec![said_once, bot("a2", "Fissato", 8., true)]), ('B', "Studio", false, vec![bot("b1", "Lontano", 7., false)])], &[]);
        let pinned = vec!["l2".to_string()];
        let section = listed(Some((here.as_slice(), pinned.as_slice())), k.entries());
        let a1 = ChatKey::new(Computer::Paired(pin('A')), "a1").unwrap();
        let (list, inside) = bot_nodes(&section, &Plus::Anywhere, false, Some(&a1), None);
        assert_eq!(list.said(), ("sb-bots", "Bot", None, None, false, false));
        let inside: Vec<Said> = inside.iter().map(|n| n.said()).collect();
        let (a, b) = (pin('A'), pin('B'));
        let keys = |k: &str, id: String| format!("{k}:{id}");
        let (a1t, a2t, b1t) = (format!("{a}/chat/a1"), format!("{a}/chat/a2"), format!("{b}/chat/b1"));
        let (a2, a2m, a1r, a1m, a1p, b1) = (keys("rail", a2t.clone()), keys("bot-more", a2t), keys("bot", a1t.clone()), keys("bot-more", a1t.clone()), keys("bot-pin", a1t), keys("bot", b1t));
        let p = Some("sb-bots");
        assert_eq!(inside, [
            ("bots-left", "Sposta i Bot a sinistra", None, p, false, true),
            ("bots-new", "Nuovo Bot", None, p, false, true),
            ("rail:l2", "Due", None, p, false, true),
            ("bot-more:l2", "Opzioni di Due", None, p, false, true),
            (a2.as_str(), "Fissato · Mac-mini", Some("Codex"), p, false, true),
            (a2m.as_str(), "Opzioni di Fissato · Mac-mini", None, p, false, true),
            ("bot:l1", "Uno", None, p, false, true),
            ("bot-more:l1", "Opzioni di Uno", None, p, false, true),
            ("bot-pin:l1", "Fissa Uno", None, p, false, true),
            (a1r.as_str(), "Segretario2 · Mac-mini", Some("Ciao"), p, true, true),
            (a1m.as_str(), "Opzioni di Segretario2 · Mac-mini", None, p, false, true),
            (a1p.as_str(), "Fissa Segretario2 · Mac-mini", None, p, false, true),
            // Its Computer not said now: read, as last read, with nothing to ask.
            (b1.as_str(), "Lontano · Studio", Some("Ultima lettura"), p, false, false),
        ]);
        // Not in front, what it said unread is said first.
        let (_, inside) = bot_nodes(&section, &Plus::Anywhere, false, None, None);
        assert_eq!(inside[9].said().2, Some("Unread, Ciao"));
        // No Bot anywhere: the invitation, pressable.
        let (_, inside) = bot_nodes(&listed(None, Vec::new()), &Plus::Anywhere, true, None, None);
        assert_eq!(inside.last().map(|n| n.said()), Some(("bots-first", "Crea un bot", None, p, false, true)));
    }

    #[test]
    fn a_part_of_per_computer_reads_its_own_bots_and_its_own_plus() {
        let k = computers(&[('A', "Mac-mini", true, vec![bot("a1", "Segretario2", 9., false)])], &[]);
        let local_state = cadrega_core_client::SidebarState::default();
        let view = crate::computers_view::ComputersView::default();
        let source = merged::Source::there(&k.entries()[0], &local_state, &view, &[], "");
        let plus = Plus::There(source.computer.clone(), "Mac-mini".into());
        let (list, inside) = bot_nodes(&of_sources([&source]), &plus, false, None, None);
        let a = pin('A');
        let (section, add, row, more, pinned) = (format!("sb-bots:{a}"), format!("bot-new:{a}"), format!("bot:{a}/chat/a1"), format!("bot-more:{a}/chat/a1"), format!("bot-pin:{a}/chat/a1"));
        assert_eq!(list.said(), (section.as_str(), "Bot · Mac-mini", None, None, false, false));
        let p = Some(section.as_str());
        assert_eq!(inside.iter().map(|n| n.said()).collect::<Vec<Said>>(), [
            (add.as_str(), "Nuovo Bot su Mac-mini", None, p, false, true),
            (row.as_str(), "Segretario2 · Mac-mini", Some("Codex"), p, false, true),
            (more.as_str(), "Opzioni di Segretario2 · Mac-mini", None, p, false, true),
            (pinned.as_str(), "Fissa Segretario2 · Mac-mini", None, p, false, true),
        ]);
    }

    #[test]
    fn the_readers_combined_plus_opens_the_form_in_one_press() {
        use gpui::AppContext;
        let paired = computers(&[('A', "Mac-mini", true, vec![])], &[]);
        let (_, nodes) = bot_nodes(&listed(None, paired.entries()), &Plus::Anywhere, true, None, None);
        let mut app = gpui::TestAppContext::single();
        let cx = app.add_empty_window();
        let shell = cx.new(|cx| Shell::new(crate::helper::Helper::none().0, cx));
        let press = nodes.iter().find(|n| n.said().0 == "bots-new").unwrap().pressed().unwrap();
        cx.update(|window, app| shell.update(app, |s, cx| {
            press(s, window, cx);
            assert!(s.bot.form.is_some());
            assert_eq!(s.overlay.as_ref().unwrap()["kind"], "bot.create");
            assert!(!s.sidebar.menu.is_open("bots-new"));
        }));
    }

    #[test]
    fn a_reader_pins_a_bot_from_its_row_as_the_pointer_does() {
        use gpui::AppContext;
        let here = local(&[bot("l1", "Uno", 3., false)]);
        let k = computers(&[('A', "Mac-mini", true, vec![bot("a1", "Segretario2", 9., false)])], &[]);
        let section = listed(Some((here.as_slice(), &[][..])), k.entries());
        let (_, inside) = bot_nodes(&section, &Plus::Anywhere, false, None, None);
        let press = |key: &str| inside.iter().find(|n| n.said().0 == key).and_then(|n| n.pressed()).unwrap_or_else(|| panic!("{key} pressable"));
        let (local_pin, paired_pin) = (press("bot-pin:l1"), press(&format!("bot-pin:{}/chat/a1", pin('A'))));
        let (helper, _wire) = crate::helper::Helper::piped();
        let mut app = gpui::TestAppContext::single();
        let cx = app.add_empty_window();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        shell.update(cx, |s, _| {
            let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
            model.state.bootstrap(model.state.since(), serde_json::from_value(json!({"conversations":[bot("l1", "Uno", 3., false)],"approvals":[],"defaultCwd":"/w","providers":[]})).unwrap());
            s.model = Some(model);
        });
        // This Mac's Bot: pinned in this Mac's arrangement, as its row's pin does.
        cx.update(|window, app| shell.update(app, |s, cx| local_pin(s, window, cx)));
        shell.update(cx, |s, _| assert!(s.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_some_and(|state| state.pinned.contains(&"l1".to_string()))));
        // The paired Bot: its owner is asked, as its owner's menu's «Fissa» asks; with no broker
        // here the write is refused and the window says so for that row.
        cx.update(|window, app| shell.update(app, |s, cx| paired_pin(s, window, cx)));
        let a1 = ChatKey::new(Computer::Paired(pin('A')), "a1").unwrap();
        shell.update(cx, |s, _| assert_eq!(s.sidebar.notice.as_ref().map(|(row, words)| (row.clone(), words.to_string())), Some((Some(a1), "La riga è cambiata. Riapri il menu.".to_string()))));
    }
}
