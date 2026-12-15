//! Hover cards (SidebarCards.tsx): a chat's, a project's, a Bot's, beside the row the pointer
//! rests on, as native popovers (popover.rs), so they reach over the chat as the web build's
//! do. The board's timing: a card waits 350 ms on a row (300 on a Bot's square), then follows
//! the pointer from row to row at once while one is up or has just gone (400 ms). Leaving the
//! row hides it after 140 ms, unless the pointer went onto it.
use super::bots::{face, name};
use super::rows::{pr_glyph, pr_look};
use super::style::{Marks, cards as k, kind};
use super::{Event, find};
use crate::kit::elements::{ButtonKind, IconButton, surface};
use crate::kit::fonts::Tracking;
use crate::kit::text::{Type, Typeset};
use crate::kit::{Theme, icon};
use crate::popover::{self, Place};
use crate::shell::Shell;
use cadrega_core_client::Conversation;
use cadrega_sidebar::{SidebarOp, basename, current_pull_request, home_path, pull_request_visual, relative_time};
use gpui::{
    AppContext as _,
    AnyWindowHandle, App, ClickEvent, Context, Hsla, InteractiveElement, IntoElement, ParentElement, Render, SharedString, StatefulInteractiveElement, Styled, Task,
    WeakEntity, Window, div, prelude::FluentBuilder, px,
};
use std::time::{Duration, Instant};

/// What a card is about.
#[derive(Clone, Debug, PartialEq)]
pub enum Card {
    Chat(String),
    /// A folder, by its path.
    Project(String),
    /// A Bot's row in the sidebar.
    Bot(String),
    /// A Bot's square in the rail: the card is centred beside it.
    RailBot(String),
    /// A Bot's pinned tile in the sidebar's grid: the card goes where a row's goes, over the
    /// sidebar's edge, centred on the tile (beside it, it covered the tile next to it).
    Tile(String),
    /// A chapter's tick on a chat's ruler (timeline/chapters.rs): the card is centred beside it.
    /// The chat with its Computer, and the timeline entity that drew the tick (its `serial`):
    /// what the card does later goes to that entity only, if it is still the one reading the chat.
    Chapter { chat: crate::front::ChatKey, run: String, owner: u64 },
}

impl Card {
    /// Where its anchor was drawn (`placed`).
    pub(crate) fn key(&self) -> String {
        match self {
            Card::Chat(id) => format!("chat:{id}"),
            Card::Project(cwd) => format!("group:{cwd}"),
            Card::Bot(id) => format!("bot:{id}"),
            Card::RailBot(id) | Card::Tile(id) => format!("rail:{id}"),
            Card::Chapter { chat, run, .. } => format!("chapter:{}:{run}", chat.text()),
        }
    }

    fn delay(&self) -> u64 {
        match self {
            Card::RailBot(_) | Card::Tile(_) => 300,
            // The ruler is read by gliding along it: the first card comes sooner.
            Card::Chapter { .. } => 200,
            _ => k::DELAY_MS,
        }
    }

    /// Whether the pointer leaving `left`'s anchor leaves this card's: the same card, or for a
    /// chapter any tick of the same ruler (the ruler says it was left, not from which tick).
    fn left_by(&self, left: &Card) -> bool {
        match (self, left) {
            (Card::Chapter { chat, owner, .. }, Card::Chapter { chat: from, owner: of, .. }) => chat == from && owner == of,
            _ => self == left,
        }
    }

    /// Where the card goes, `size` across, beside its anchor (`x, y, w, h`), the sidebar's right
    /// edge at `edge`, in a window `viewport` tall: centred beside a rail's square or a chapter's
    /// tick; 7 px over the sidebar's edge for what the sidebar lists, its top on a row's, centred
    /// on a tile (beside a tile it covered the next one); kept 8 px inside the window.
    fn place(&self, (x, y, w, h): (f32, f32, f32, f32), (_, height): (f32, f32), edge: f32, viewport: f32) -> (f32, f32) {
        let (left, top) = match self {
            Card::RailBot(_) | Card::Chapter { .. } => (x + w + 8.5, y + h / 2. - height / 2.),
            Card::Tile(_) => (edge - k::OVERLAP, y + h / 2. - height / 2.),
            _ => (edge - k::OVERLAP, y),
        };
        (left, top.min(viewport - height - 8.).max(8.))
    }
}

/// What the pointer coming onto a card's anchor, or leaving it, asks of the cards.
#[derive(Debug, PartialEq)]
enum Pointer {
    /// Nothing more: that card is up already, cards wait meanwhile, the pointer went onto the
    /// card itself, or the anchor left is not the one the pointer was on.
    Stay,
    /// The card comes after so many ms (none while one is up or has just gone).
    Wait(u64),
    /// The card waited for shows now.
    Show,
    /// The card up goes after the hide's delay.
    Hide,
}

#[derive(Default)]
pub struct Cards {
    pub(crate) shown: Option<(Card, AnyWindowHandle)>,
    face: Option<gpui::Entity<crate::kit::faces::CardFace>>,
    waiting: Option<Task<()>>,
    hiding: Option<Task<()>>,
    /// The next card comes at once until then.
    quick_until: Option<Instant>,
    /// The pointer is on the card (one with something to press).
    on_card: bool,
    /// Where its row was when it showed: it goes with the row (chrome.rs, `popovers_follow`).
    anchor: Option<gpui::Bounds<gpui::Pixels>>,
    /// The card whose anchor the pointer is on, as the anchors' hovers said it. GPUI tells the
    /// hovers of one move in the reverse of their drawing (vendor/gpui window.rs, the bubble
    /// phase): from a row onto the one drawn after it, the next row's arrival comes first and
    /// the first row's leave after it. That leave is of an anchor the pointer has already left,
    /// and changes nothing: it would take back the next row's card and hide the one up.
    under: Option<Card>,
}

impl Cards {
    pub(crate) fn face_rest(&self, id: &str, body: &str, hue: &str, mode: crate::kit::css::Mode, cx: &mut App) {
        if let Some(face) = &self.face {
            face.update(cx, |f, cx| f.set_rest(id, body, hue, mode, cx));
        }
    }

    pub(crate) fn face_frame(&self, id: &str, svg: Option<String>, cx: &mut App) {
        if let Some(face) = &self.face {
            face.update(cx, |f, cx| f.set_frame(id, svg, cx));
        }
    }

    /// The row the card shows beside, and where it was then.
    pub fn anchor(&self) -> Option<(String, gpui::Bounds<gpui::Pixels>)> {
        let (card, _) = self.shown.as_ref()?;
        Some((card.key(), self.anchor?))
    }

    pub fn remove(&mut self, cx: &mut App) {
        self.waiting = None;
        self.hiding = None;
        self.on_card = false;
        if let Some((_, handle)) = self.shown.take() {
            self.face = None;
            // At once: the next card may be shown in the same moment, and the system's fade
            // would leave this one beside it.
            popover::withdraw(handle, cx);
            self.quick_until = Some(Instant::now() + Duration::from_millis(k::QUICK_MS));
        }
    }

    /// The pointer came onto `card`'s anchor; `blocked`: a menu is open or the chrome moves
    /// (SidebarCards.tsx's `chromeMoving`), no cards meanwhile.
    fn entered(&mut self, card: &Card, blocked: bool, now: Instant) -> Pointer {
        self.under = Some(card.clone());
        if blocked {
            return Pointer::Stay;
        }
        self.hiding = None;
        // Another card waited for is not this one's.
        self.waiting = None;
        if self.shown.as_ref().is_some_and(|(shown, _)| shown == card) {
            return Pointer::Stay;
        }
        let quick = self.shown.is_some() || self.quick_until.is_some_and(|t| now < t);
        Pointer::Wait(if quick { 0 } else { card.delay() })
    }

    /// The pointer left `card`'s anchor.
    fn left(&mut self, card: &Card) -> Pointer {
        if !self.under.as_ref().is_some_and(|under| under.left_by(card)) {
            return Pointer::Stay;
        }
        self.under = None;
        self.waiting = None;
        if self.on_card { Pointer::Stay } else { Pointer::Hide }
    }

    /// The wait for `card` is over; `on` says whether the pointer is on a card's anchor as drawn
    /// last (`sidebar::pointer_on`). It shows only with the pointer still there: rows and tiles
    /// move under a pointer at rest (a Computer's catalogue, a Bot pinned or gone, a scroll), GPUI
    /// tells hovers on moves only, and the card waited for may have left it. Then the card up
    /// goes too, unless the pointer is on its anchor or on the card. The anchor that came under
    /// the pointer is told at its next move, as GPUI tells every hover: the shell knows only where
    /// anchors were drawn, not which offer a card, which each one's hover says. A chapter's tick
    /// is the ruler's to say (`chapter_hover`, from the ruler's own pointer).
    fn due(&mut self, card: &Card, on: &dyn Fn(&Card) -> Option<bool>) -> Pointer {
        let here = |c: &Card| matches!(c, Card::Chapter { .. }) || on(c) == Some(true);
        if here(card) {
            return Pointer::Show;
        }
        if self.under.as_ref() == Some(card) {
            self.under = None;
        }
        match &self.shown {
            Some((up, _)) if !here(up) && !self.on_card => Pointer::Hide,
            _ => Pointer::Stay,
        }
    }
}

/// What a card shows, taken from the model when it opens.
enum Content {
    /// `pr`: its pull request's title, its glyph (shape, colour, dot) and its page's address.
    Chat { title: SharedString, age: String, place: String, pr: Option<(SharedString, &'static str, Hsla, Option<Hsla>, SharedString)> },
    Project { cwd: String, count: usize, pinned: bool },
    Bot { key: crate::front::ChatKey, conversation: Box<Conversation>, members: Vec<Conversation>, name: String, preview: String },
    /// A chapter: its answer's provider, the message's first line, the answer's beginning.
    Chapter { chat: crate::front::ChatKey, run: String, owner: u64, provider: String, title: SharedString, preview: SharedString, saved: bool },
}

struct CardView {
    face: Option<gpui::Entity<crate::kit::faces::CardFace>>,
    content: Content,
    theme: Theme,
    marks: Marks,
    shell: WeakEntity<Shell>,
}

impl Shell {
    /// The pointer came onto a row, or left it.
    pub(crate) fn hover_card(&mut self, card: Card, hovered: bool, window: &mut Window, cx: &mut Context<Self>) {
        let blocked = self.sidebar.menu.open_key().is_some() || self.panel.menu.is_some() || self.chrome_motion.moving();
        let cards = &mut self.sidebar.cards;
        let step = if hovered { cards.entered(&card, blocked, Instant::now()) } else { cards.left(&card) };
        self.card_step(card, step, window, cx);
    }

    /// What the cards asked: wait for a card, show it, or hide the one up after the hide's delay.
    fn card_step(&mut self, card: Card, step: Pointer, window: &mut Window, cx: &mut Context<Self>) {
        let cards = &mut self.sidebar.cards;
        match step {
            Pointer::Stay => {}
            Pointer::Show => {
                if !self.chrome_motion.moving() {
                    self.show_card(card, window, cx);
                }
            }
            Pointer::Wait(delay) => {
                cards.waiting = Some(cx.spawn_in(window, async move |this, cx| {
                    cx.background_executor().timer(Duration::from_millis(delay)).await;
                    let _ = this.update_in(cx, |shell, window, cx| {
                        let (placed, mouse) = (shell.sidebar.placed.clone(), window.mouse_position());
                        let step = shell.sidebar.cards.due(&card, &|c| crate::sidebar::pointer_on(&placed, &c.key(), mouse));
                        shell.card_step(card, step, window, cx);
                    });
                }));
            }
            Pointer::Hide => {
                cards.hiding = Some(cx.spawn_in(window, async move |this, cx| {
                    cx.background_executor().timer(Duration::from_millis(k::HIDE_MS)).await;
                    let _ = this.update(cx, |shell, cx| {
                        if !shell.sidebar.cards.on_card {
                            shell.sidebar.cards.remove(cx);
                        }
                    });
                }));
            }
        }
    }

    pub(crate) fn show_card(&mut self, card: Card, window: &mut Window, cx: &mut Context<Self>) {
        let Some(anchor) = self.sidebar.placed.borrow().get(&card.key()).copied() else { return };
        let Some(content) = self.card_content(&card, cx) else { return };
        let (width, height) = content.size(window, &self.theme);
        let sidebar = self.frame.regions().sidebar;
        let (left, top) = card.place(popover::edges(anchor), (width, height), sidebar.x + sidebar.w, f32::from(window.viewport_size().height));
        let interactive = matches!(&content, Content::Project { .. } | Content::Chat { pr: Some(_), .. } | Content::Chapter { .. });
        let face = match &content {
            Content::Bot { key, conversation, .. } if key.computer().pin().is_none() && conversation.group.is_none() => {
                conversation.bot.as_ref().map(|profile| cx.new(|_| crate::kit::faces::CardFace::new(key.id(), &profile.shape, &profile.color, self.theme.mode)))
            }
            _ => None,
        };
        let view = CardView { face: face.clone(), content, theme: self.theme.clone(), marks: self.sidebar.marks, shell: cx.entity().downgrade() };
        self.sidebar.cards.remove(cx);
        let place = Place { at: (left.round(), top.round()), size: (width, height), interactive, glass: self.theme.glass.menus.map(|g| g.blur) };
        if let Some(handle) = popover::open(window, place, cx, |_, cx| cx.new(|_| view)) {
            self.sidebar.cards.shown = Some((card, handle));
            self.sidebar.cards.face = face;
            cx.notify();
            self.sidebar.cards.anchor = Some(anchor);
            self.sidebar.cards.quick_until = None;
        }
    }

    fn card_content(&self, card: &Card, cx: &App) -> Option<Content> {
        let model = self.model.as_ref()?;
        Some(match card {
            Card::Chapter { chat, run, owner } => {
                let (entity, id) = self.timeline_of(chat).filter(|(e, _)| e.read(cx).serial == *owner)?;
                let c = entity.read(cx).chapter_card(id, run)?;
                Content::Chapter { chat: chat.clone(), run: run.clone(), owner: *owner, provider: c.provider, title: c.title.into(), preview: c.preview.into(), saved: c.saved }
            }
            Card::Chat(id) => {
                let c = find(Some(model), id)?;
                let pr = current_pull_request(model.pull_requests.get(id).map(Vec::as_slice)).map(|c| {
                    let pr = &c.pull_request;
                    let (shape, color, dot) = pr_look(pull_request_visual(pr), &self.sidebar.marks);
                    let title = if pr.title.is_empty() { format!("PR #{}", pr.number) } else { pr.title.clone() };
                    (SharedString::from(title), shape, color, dot, SharedString::from(pr.url.clone()))
                });
                Content::Chat {
                    title: c.title.clone().into(),
                    age: relative_time(c.updated_at, self.now()),
                    // As Codex's card names a chat without a project.
                    place: if c.projectless { cadrega_i18n::t("shell.sidebar.recents").into() } else { basename(&c.cwd).to_string() },
                    pr,
                }
            }
            Card::Project(cwd) => {
                let state = model.sidebar.clone().unwrap_or_default();
                let count = model.state.conversations.iter().filter(|c| c.bot.is_none() && !c.is_hidden_started() && c.cwd == *cwd && !state.archived.contains(&c.id)).count();
                Content::Project { cwd: cwd.clone(), count, pinned: state.pinned_projects.contains(cwd) }
            }
            Card::Bot(id) | Card::RailBot(id) | Card::Tile(id) => {
                let key = crate::front::ChatKey::parse(id)?;
                if let Some(pin) = key.computer().pin() {
                    let entry = self.paired_entry(pin)?;
                    let current = entry.rows.iter().find(|c| c.id == key.id());
                    let c = current.or_else(|| entry.unconfirmed_bots.get(key.id()).map(|(chat, _)| chat))?;
                    c.bot.as_ref()?;
                    let preview = if current.is_some() && self.computer_reachable_now(pin) && crate::paired::readable(entry).is_some() {
                        cadrega_sidebar::bot_status(c, &entry.rows)
                    } else {
                        cadrega_i18n::t("shell.sidebar.lastRead").into()
                    };
                    return Some(Content::Bot { key, conversation: Box::new(c.clone()), members: Vec::new(), name: format!("{} · {}", name(c), entry.name), preview });
                }
                let c = find(Some(model), key.id())?;
                c.bot.as_ref()?;
                let members = c.group.iter().flat_map(|g| g.members.iter()).filter_map(|m| find(Some(model), m).cloned()).collect();
                Content::Bot { key, conversation: Box::new(c.clone()), members, name: name(c), preview: model.bot_status(c) }
            }
        })
    }

    /// The timeline that made a chapter's card, if it still reads that chat: none once its
    /// Computer was retired or its reader made again (a card's press after that ENDS).
    fn chapter_timeline(&self, chat: &crate::front::ChatKey, owner: u64, cx: &App) -> Option<(gpui::Entity<crate::timeline::native::NativeTimeline>, String)> {
        self.timeline_of(chat).filter(|(e, _)| e.read(cx).serial == owner).map(|(e, id)| (e.clone(), id.to_string()))
    }

    /// A chapter's card pressed: the chat is read from it, and the card goes.
    pub(crate) fn read_chapter(&mut self, chat: &crate::front::ChatKey, run: &str, owner: u64, cx: &mut Context<Self>) {
        if let Some((entity, id)) = self.chapter_timeline(chat, owner, cx) {
            entity.update(cx, |t, cx| {
                t.go_to_chapter(&id, run);
                cx.notify();
            });
        }
        self.sidebar.cards.remove(cx);
    }

    /// A chapter's bookmark: saved, or no longer; its tick shows it on the ruler. A paired
    /// Computer's reader keeps it in memory only (its chapters' store is none).
    pub(crate) fn save_chapter(&mut self, chat: &crate::front::ChatKey, run: &str, owner: u64, cx: &mut Context<Self>) {
        if let Some((entity, id)) = self.chapter_timeline(chat, owner, cx) {
            entity.update(cx, |t, cx| {
                t.toggle_saved(&id, run);
                cx.notify();
            });
        }
    }

    /// The pointer onto a card that has something to press, or off it.
    fn card_hovered(&mut self, on: bool, cx: &mut Context<Self>) {
        self.sidebar.cards.on_card = on;
        if !on {
            self.sidebar.cards.remove(cx);
        }
    }
}

impl Content {
    /// The card's size: fixed rows, or for a Bot its name and two lines at most of what it said.
    fn size(&self, window: &Window, theme: &Theme) -> (f32, f32) {
        let (w, h) = self.content_size(window, theme);
        let inset = theme.hover_card.inset();
        // A Bot's card (`.cc-bc`) has paddings of its own, and keeps them.
        if matches!(self, Content::Bot { .. }) { (w, h) } else { (w, h + 2. * inset) }
    }

    fn content_size(&self, window: &Window, theme: &Theme) -> (f32, f32) {
        match self {
            Content::Chat { pr, .. } => (k::WIDTH, 2. * k::PAD + k::TITLE_ROW + k::ROW + if pr.is_some() { k::ROW } else { 0. }),
            Content::Project { .. } => (k::WIDTH, 2. * k::PAD + k::TITLE_ROW + 3. * k::ROW + 2. * k::SEPARATOR),
            Content::Chapter { preview, .. } => {
                let w = super::style::text_width(window, preview, kind(14., 20., 400., Tracking::Body), theme.font);
                let lines = if preview.is_empty() { 0. } else { (w / (k::CHAPTER_WIDTH - 31.)).ceil().clamp(1., 3.) };
                (k::CHAPTER_WIDTH, 2. * k::PAD + k::TITLE_ROW + if lines > 0. { 20. * lines + 7. } else { 0. })
            }
            Content::Bot { name, preview, .. } => {
                let name_w = super::style::text_width(window, name, kind(15., 20., 500., Tracking::Body), theme.font);
                let preview_w = super::style::text_width(window, preview, kind(14.5, 18., 400., Tracking::Body), theme.font);
                let room = k::BOT_WIDTH - 23.;
                let inner = room.min((18. + 7. + name_w).max(preview_w));
                let lines = if preview.is_empty() { 0. } else if preview_w > room { 2. } else { 1. };
                (inner.ceil() + 23., 9. + 20. + if lines > 0. { 4. + 18. * lines } else { 0. } + 11.)
            }
        }
    }
}

impl Render for CardView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (t, mk) = (&self.theme, &self.marks);
        let shell = self.shell.clone();
        // Inside the border its style gives it (Fumé's rim, the glass's edge).
        let inset = t.hover_card.inset();
        let base = surface(&t.hover_card, t.corners)
            .id("card")
            .size_full()
            .px(px(inset))
            .text_color(t.menu.text)
            .typeset(kind(15., 20., 400., Tracking::Body), t.font)
            .on_hover(move |on, _, cx| {
                let _ = shell.update(cx, |shell, cx| shell.card_hovered(*on, cx));
            });
        let row = |title: bool| div().flex().items_center().gap(px(10.5)).min_w_0().h(px(if title { k::TITLE_ROW } else { k::ROW })).pl(px(15.5)).pr(px(14.5));
        let ico = |child: gpui::AnyElement| div().flex_none().size(px(16.)).flex().items_center().justify_center().text_color(mk.card_icon).child(child);
        let sep = || div().h(px(1.)).mx(px(10.)).my(px(4.5)).bg(t.divider.color);
        match &self.content {
            Content::Chat { title, age, place, pr } => base
                .py(px(k::PAD + inset))
                .child(
                    // Its parts' gaps as margins: GPUI leaves gaps out where an auto margin
                    // takes the free space.
                    row(true)
                        .gap_0()
                        .child(div().flex_initial().min_w_0().truncate().typeset(Type::CARD_TITLE, t.font).child(title.clone()))
                        .child(div().flex_none().ml(px(12.5)).text_color(mk.card_dim).child(icon("inline/cc/laptop").size(px(17.))))
                        .child(div().flex_none().ml_auto().pl(px(24.5)).typeset(kind(14., 20., 400., Tracking::Body), t.font).text_color(mk.card_dim).child(age.clone())),
                )
                .child(row(false).child(ico(icon("sidebar/folderOpen").size(px(17.)).into_any_element())).child(div().flex_1().truncate().child(place.clone())))
                .when_some(pr.clone(), |d, (title, shape, color, dot, url)| {
                    let shell = self.shell.clone();
                    let hover = mk.card_hover;
                    d.child(
                        row(false)
                            .id("pr")
                            .mx(px(4.5))
                            .pl(px(11.))
                            .pr(px(10.))
                            .rounded(px(8.))
                            .hover(move |s| s.bg(hover))
                            .child(ico(pr_glyph(shape, color, dot, 17.).into_any_element()))
                            .child(div().flex_1().truncate().child(title))
                            .on_click(move |_: &ClickEvent, _, cx| {
                                let _ = shell.update(cx, |shell, cx| shell.sidebar.cards.remove(cx));
                                // Its page on GitHub, in the person's browser; nothing else is
                                // opened from here (the web build's `openGitHub`).
                                if url.starts_with("https://github.com/") {
                                    cx.open_url(&url);
                                } else {
                                    eprintln!("pull request: not a page of GitHub's, not opened: {url}");
                                }
                            }),
                    )
                }),
            Content::Project { cwd, count, pinned } => {
                let folder = cwd.clone();
                let shell = self.shell.clone();
                base.py(px(k::PAD + inset))
                    .child(
                        row(true)
                            .child(ico(icon("sidebar/folderOpen").size(px(17.)).into_any_element()))
                            .child(div().flex_1().truncate().child(basename(cwd).to_string()))
                            .child(
                                div().ml_auto().child(
                                    IconButton::new("pin", if *pinned { "sidebar/pinFilled" } else { "sidebar/pin" }, ButtonKind::Sidebar, t).on(*pinned).glyph(17.).on_click(cx.listener(
                                        move |view: &mut CardView, _: &ClickEvent, _, cx| {
                                            // Pinned or not as the sidebar has it at the press, not as it
                                            // was when the card opened: a second press takes the pin off.
                                            let now = shell.update(cx, |shell, cx| {
                                                let pinned = shell.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_some_and(|s| s.pinned_projects.contains(&folder));
                                                shell.sidebar_event(Event::Arrange(SidebarOp::PinProject { cwd: folder.clone(), pinned: !pinned }), cx);
                                                !pinned
                                            });
                                            if let (Ok(now), Content::Project { pinned, .. }) = (now, &mut view.content) {
                                                *pinned = now;
                                            }
                                            cx.notify();
                                        },
                                    )),
                                ),
                            ),
                    )
                    .child(
                        row(false)
                            .child(ico(icon("inline/cc/chat").size(px(17.)).into_any_element()))
                            .child(div().flex_1().truncate().child(format!("{count} {}", if *count == 1 { "chat" } else { "chats" }))),
                    )
                    .child(sep())
                    .child(row(false).child(ico(icon("sidebar/folderOpen").size(px(17.)).into_any_element())).child(div().flex_1().truncate().child(home_path(cwd))))
                    .child(sep())
                    // Cadrega has nothing to edit on a project yet: the row waits, dimmed.
                    .child(
                        row(false)
                            .mx(px(4.5))
                            .pl(px(11.))
                            .pr(px(10.))
                            .text_color(t.menu.disabled)
                            .child(div().flex_none().size(px(16.)).flex().items_center().justify_center().child(icon("sidebar/settings").size(px(17.))))
                            .child(div().flex_1().truncate().child(cadrega_i18n::t("shell.sidebar.editProject"))),
                    )
            }
            Content::Chapter { chat, run, owner, provider, title, preview, saved } => {
                let (read, keep) = (self.shell.clone(), self.shell.clone());
                let (read_at, keep_at) = ((chat.clone(), run.clone(), *owner), (chat.clone(), run.clone(), *owner));
                let saved = *saved;
                base.py(px(k::PAD + inset))
                    .cursor_pointer()
                    // The chapter is read from its message.
                    .on_click(move |_: &ClickEvent, _, cx| {
                        let _ = read.update(cx, |shell, cx| shell.read_chapter(&read_at.0, &read_at.1, read_at.2, cx));
                    })
                    .child(
                        row(true)
                            .gap_0()
                            .child(div().flex_none().mr(px(9.)).child(super::marks::mark(provider, mk.card_dim, 15.)))
                            .child(div().flex_1().min_w_0().truncate().typeset(Type::CARD_TITLE, t.font).child(title.clone()))
                            .child(
                                div().flex_none().ml(px(10.)).child(
                                    IconButton::new("save", if saved { "sidebar/bookmarkFilled" } else { "sidebar/bookmark" }, ButtonKind::Sidebar, t).on(saved).glyph(17.).on_click(cx.listener(
                                        move |view: &mut CardView, _: &ClickEvent, _, cx| {
                                            cx.stop_propagation();
                                            if let Content::Chapter { saved, .. } = &mut view.content {
                                                *saved = !*saved;
                                            }
                                            let (chat, run, owner) = keep_at.clone();
                                            let _ = keep.update(cx, |shell, cx| shell.save_chapter(&chat, &run, owner, cx));
                                            cx.notify();
                                        },
                                    )),
                                ),
                            ),
                    )
                    .when(!preview.is_empty(), |d| {
                        d.child(div().pl(px(15.5)).pr(px(14.5)).pb(px(7.)).text_color(mk.card_dim).typeset(kind(14., 20., 400., Tracking::Body), t.font).line_clamp(3).child(preview.clone()))
                    })
            }
            Content::Bot { key, conversation, members, name, preview } => base
                .pt(px(9.))
                .pr(px(12.))
                .pb(px(11.))
                .pl(px(11.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(7.))
                        .min_w_0()
                        .child(div().flex_none().h(px(20.)).flex().items_center().child({
                            if key.computer().pin().is_some() {
                                div().size(px(18.)).child(super::bots::paired_face(conversation, 18., t.mode))
                            } else if let Some(player) = &self.face {
                                div().size(px(18.)).child(player.clone())
                            } else {
                                div().size(px(18.)).child(face(conversation, members, 18., t.mode, None))
                            }
                        }))
                        .child(div().truncate().font_weight(gpui::FontWeight::MEDIUM).child(name.clone())),
                )
                .when(!preview.is_empty(), |d| {
                    d.child(div().mt(px(4.)).typeset(kind(14.5, 18., 400., Tracking::Body), t.font).text_color(t.menu.text.opacity(0.58)).line_clamp(2).child(preview.clone()))
                }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Nothing;

    impl Render for Nothing {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div()
        }
    }

    /// `card` up, the pointer on its anchor.
    fn up(card: &Card) -> Cards {
        let handle: AnyWindowHandle = gpui::WindowHandle::<Nothing>::new(gpui::WindowId::from(1)).into();
        Cards { shown: Some((card.clone(), handle)), under: Some(card.clone()), ..Default::default() }
    }

    fn rows() -> (Card, Card) {
        // This Mac's Bot, and a paired Computer's below it.
        (Card::Bot("release".into()), Card::Bot("CCCA/chat/segretario2".into()))
    }

    #[test]
    fn a_row_left_after_the_next_was_entered_keeps_the_next_ones_card() {
        // One move from a row onto the next: GPUI tells the arrival first, the leave after it.
        let (a, b) = rows();
        let mut cards = up(&a);
        assert_eq!(cards.entered(&b, false, Instant::now()), Pointer::Wait(0));
        assert_eq!(cards.left(&a), Pointer::Stay);
        assert_eq!(cards.under, Some(b));
    }

    #[test]
    fn a_row_left_before_the_next_is_entered_hands_the_card_on_at_once() {
        let (a, b) = rows();
        let mut cards = up(&a);
        assert_eq!(cards.left(&a), Pointer::Hide);
        assert_eq!(cards.entered(&b, false, Instant::now()), Pointer::Wait(0));
        assert_eq!(cards.under, Some(b));
    }

    #[test]
    fn the_pointer_gone_through_the_next_row_hides_the_card_up() {
        let (a, b) = rows();
        let mut cards = up(&a);
        cards.entered(&b, false, Instant::now());
        assert_eq!(cards.left(&a), Pointer::Stay);
        assert_eq!(cards.left(&b), Pointer::Hide);
        assert_eq!(cards.under, None);
    }

    #[test]
    fn back_on_the_row_whose_card_is_up_nothing_else_comes() {
        let (a, b) = rows();
        let mut cards = up(&a);
        cards.entered(&b, false, Instant::now());
        assert_eq!(cards.entered(&a, false, Instant::now()), Pointer::Stay);
        // The leave of the row passed, told late.
        assert_eq!(cards.left(&b), Pointer::Stay);
        assert_eq!(cards.under, Some(a));
    }

    #[test]
    fn with_no_card_up_a_tile_and_a_row_wait_their_own_delays() {
        let mut cards = Cards::default();
        let now = Instant::now();
        assert_eq!(cards.entered(&Card::RailBot("memorio".into()), false, now), Pointer::Wait(300));
        assert_eq!(cards.left(&Card::RailBot("memorio".into())), Pointer::Hide);
        assert_eq!(cards.entered(&Card::Bot("release".into()), false, now), Pointer::Wait(k::DELAY_MS));
        // One gone a moment ago: the next comes at once.
        cards.quick_until = Some(now + Duration::from_millis(k::QUICK_MS));
        assert_eq!(cards.entered(&Card::Bot("segretario".into()), false, now), Pointer::Wait(0));
    }

    #[test]
    fn while_a_menu_is_open_the_pointer_is_followed_and_nothing_shows() {
        let (a, b) = rows();
        let mut cards = Cards::default();
        assert_eq!(cards.entered(&a, true, Instant::now()), Pointer::Stay);
        assert_eq!(cards.under, Some(a.clone()));
        assert_eq!(cards.left(&b), Pointer::Stay);
        assert_eq!(cards.left(&a), Pointer::Hide);
    }

    #[test]
    fn the_ruler_left_from_any_tick_leaves_its_chapters_card() {
        let chat = crate::front::ChatKey::here("c-1").expect("a chat's key");
        let tick = Card::Chapter { chat: chat.clone(), run: "r-2".into(), owner: 7 };
        let mut cards = up(&tick);
        // Another timeline's ruler is not this one.
        assert_eq!(cards.left(&Card::Chapter { chat: chat.clone(), run: String::new(), owner: 8 }), Pointer::Stay);
        assert_eq!(cards.left(&Card::Chapter { chat, run: String::new(), owner: 7 }), Pointer::Hide);
    }

    /// Where things were drawn last: `key` at `(x, y, w, h)`.
    fn drawn(at: &[(&str, (f32, f32, f32, f32))]) -> crate::sidebar::Placed {
        let map = at.iter().map(|(k, (x, y, w, h))| (k.to_string(), gpui::Bounds::new(gpui::point(gpui::px(*x), gpui::px(*y)), gpui::size(gpui::px(*w), gpui::px(*h))))).collect();
        std::rc::Rc::new(std::cell::RefCell::new(map))
    }

    /// The wait for `card` over, the pointer at `mouse` over what `placed` says was drawn.
    fn due(cards: &mut Cards, card: &Card, placed: &crate::sidebar::Placed, mouse: (f32, f32)) -> Pointer {
        let mouse = gpui::point(gpui::px(mouse.0), gpui::px(mouse.1));
        cards.due(card, &|c| crate::sidebar::pointer_on(placed, &c.key(), mouse))
    }

    const ROW: (f32, f32, f32, f32) = (10., 300., 240., 40.);

    #[test]
    fn with_nothing_moved_the_card_comes_on_time() {
        let b = Card::Bot("release".into());
        let mut cards = Cards::default();
        assert_eq!(cards.entered(&b, false, Instant::now()), Pointer::Wait(k::DELAY_MS));
        assert_eq!(due(&mut cards, &b, &drawn(&[("bot:release", ROW)]), (100., 320.)), Pointer::Show);
    }

    #[test]
    fn a_row_moved_from_under_a_pointer_at_rest_before_its_card_came_gets_none() {
        // The pointer rests on Release; a Computer's catalogue pins a Bot above it, and its row goes
        // 40 points down: the pointer is on the row that came there, which has said nothing.
        let b = Card::Bot("release".into());
        let mut cards = Cards::default();
        cards.entered(&b, false, Instant::now());
        let moved = drawn(&[("bot:release", (10., 340., 240., 40.)), ("bot:segretario", ROW)]);
        assert_eq!(due(&mut cards, &b, &moved, (100., 320.)), Pointer::Stay);
        assert_eq!(cards.under, None);
        // Its leave, told at the next move, changes nothing.
        assert_eq!(cards.left(&b), Pointer::Stay);
    }

    #[test]
    fn a_row_moved_from_under_the_pointer_takes_the_card_up_away_too() {
        let (a, b) = rows();
        let mut cards = up(&a);
        assert_eq!(cards.entered(&b, false, Instant::now()), Pointer::Wait(0));
        let moved = drawn(&[(a.key().as_str(), (10., 200., 240., 40.)), (b.key().as_str(), (10., 380., 240., 40.))]);
        assert_eq!(due(&mut cards, &b, &moved, (100., 320.)), Pointer::Hide);
        // On its own row still, the card up stays.
        let still = drawn(&[(a.key().as_str(), ROW), (b.key().as_str(), (10., 380., 240., 40.))]);
        let mut cards = up(&a);
        cards.entered(&b, false, Instant::now());
        assert_eq!(due(&mut cards, &b, &still, (100., 320.)), Pointer::Stay);
    }

    #[test]
    fn the_pointer_gone_from_the_window_before_the_card_came_brings_none() {
        let b = Card::Bot("release".into());
        let mut cards = Cards::default();
        cards.entered(&b, false, Instant::now());
        let away = gpui::Window::POINTER_AWAY;
        assert_eq!(due(&mut cards, &b, &drawn(&[("bot:release", ROW)]), (f32::from(away.x), f32::from(away.y))), Pointer::Stay);
    }

    #[test]
    fn a_chapters_card_is_its_rulers_to_say() {
        let chat = crate::front::ChatKey::here("c-1").expect("a chat's key");
        let tick = Card::Chapter { chat, run: "r-1".into(), owner: 3 };
        let mut cards = Cards::default();
        // Its tick is a line on the ruler, the pointer beside it.
        assert_eq!(due(&mut cards, &tick, &drawn(&[(tick.key().as_str(), (900., 300., 12., 1.))]), (905., 310.)), Pointer::Show);
    }

    #[test]
    fn a_card_up_whose_row_moved_or_went_is_closed() {
        let was = gpui::Bounds::new(gpui::point(gpui::px(ROW.0), gpui::px(ROW.1)), gpui::size(gpui::px(ROW.2), gpui::px(ROW.3)));
        let anchor = || Some(("bot:release".to_string(), was));
        assert!(!crate::chrome::left_its_place(&drawn(&[("bot:release", ROW)]).borrow(), anchor()));
        assert!(crate::chrome::left_its_place(&drawn(&[("bot:release", (10., 340., 240., 40.))]).borrow(), anchor()));
        assert!(crate::chrome::left_its_place(&drawn(&[]).borrow(), anchor()));
    }

    #[test]
    fn a_tiles_card_covers_no_tile_and_the_rails_stays_beside_its_square() {
        // Three tiles 80 wide, 4 apart, centred across a sidebar 300 wide whose content is 10 in
        // from its edges (`metrics::SIDE`); the window 900 tall.
        let edge = 300.;
        let tiles = [(26., 120., 80., 86.), (110., 120., 80., 86.), (194., 120., 80., 86.)];
        let size = (279., 58.);
        let meets = |(l, t): (f32, f32), (x, y, w, h): (f32, f32, f32, f32)| l < x + w && x < l + size.0 && t < y + h && y < t + size.1;
        for (i, tile) in tiles.iter().enumerate() {
            let at = Card::Tile(format!("t{i}")).place(*tile, size, edge, 900.);
            assert!(tiles.iter().all(|other| !meets(at, *other)), "tile {i}: {at:?}");
            assert_eq!((at.0, at.1 + size.1 / 2.), (edge - k::OVERLAP, tile.1 + tile.3 / 2.));
        }
        // The rail's square: beside it, centred on it, as it was.
        let square = (8., 200., 40., 40.);
        assert_eq!(Card::RailBot("r".into()).place(square, size, edge, 900.), (8. + 40. + 8.5, 220. - size.1 / 2.));
        // A row's: over the sidebar's edge, its top on the row's.
        assert_eq!(Card::Bot("b".into()).place(ROW, size, edge, 900.), (edge - k::OVERLAP, ROW.1));
    }

    #[test]
    fn every_way_a_card_closes_takes_it_off_the_screen_at_once() {
        use gpui::AppContext as _;
        let mut cx = gpui::TestAppContext::single();
        let window = cx.add_window(|_, _| Nothing);
        let (helper, _wire) = crate::helper::Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        let chat = crate::front::ChatKey::here("c-1").expect("a chat's key");
        let mut cards = Vec::new();
        window
            .update(&mut cx, |_, window, cx| {
                shell.update(cx, |shell, cx| {
                    let place = || Place { at: (300., 200.), size: (279., 58.), interactive: false, glass: None };
                    for close in 0..3 {
                        let handle = popover::open(window, place(), cx, |_, cx| cx.new(|_| Nothing)).expect("a card's window");
                        shell.sidebar.cards.shown = Some((Card::Bot("b".into()), handle));
                        // Its row left, the pointer leaving a card with something to press, a chapter read from it.
                        match close {
                            0 => shell.sidebar.cards.remove(cx),
                            1 => shell.card_hovered(false, cx),
                            _ => shell.read_chapter(&chat, "r-1", 3, cx),
                        }
                        cards.push(handle);
                    }
                })
            })
            .unwrap();
        // Ordered out without the system's fade (`withdraw`), then closed: what AppKit then shows
        // is the window server's to say, measured on the shielded rig, not here.
        assert!(cards.iter().all(|card| crate::popover::WITHDRAWN.with(|w| w.borrow().contains(card))));
        assert_eq!(cx.update(|cx| cx.windows().len()), 1);
    }

}
