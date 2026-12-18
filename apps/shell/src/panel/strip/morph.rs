//! The chat in front's chrome on its way between home and the Panoramica (pano_morph.rs), drawn
//! from the strip's own layout: the strip is laid out every frame of the way exactly as at home
//! (`StripState::pose`, the same springs), so a resize, the tab in front changed by the window
//! chosen, or the way turned back half way all start from where the strip is. A tab that rides is
//! drawn as a picture of itself glued to its window, at its window's scale; one that cannot ride
//! (`Scene::settle_riders`) fades where it is, cut to the strip as at home; the pill once, with its
//! tab; the tools and the strip's ground where they stand. The full view's chat tab becomes its
//! window's header, and at rest the window draws it where it landed (`chat_tab_landed`): one
//! header, one owner, every frame. Pictures only: nothing here takes a press, has an id a scene
//! presses or is read out (the Panoramica's windows and chips do, meanwhile). The same for this
//! Mac's chats and a paired Computer's (its strip is laid out by this code).
use super::*;
use crate::front::Front;
use crate::pano_morph::{self as morph, Part, Role, Scene};
use crate::poses::Pose as ChatPose;

/// What a tab looks like on its way.
struct Face {
    look: Look,
    /// Its tab (none for the full view's chat).
    tab: Option<cadrega_core_client::WorkspaceTab>,
    lit: bool,
    titled: bool,
    share: f32,
    /// Its width at its place.
    to: f32,
}

/// One of the tools as drawn on its way.
enum Tool {
    Button { glyph: &'static str, size: f32, on: bool },
    Exit,
    Rule,
    /// The arrow back beside the chat, after the chat's tab at full view.
    Restore,
}

/// What the scene's parts are drawn with.
#[derive(Default)]
pub(crate) struct Shot {
    faces: HashMap<String, Face>,
    tools: HashMap<String, Tool>,
    dividers: Vec<Hsla>,
    /// What shows of the scrolling tabs at home: a tab that stays is cut to it.
    tab_clip: Option<Rect>,
    /// The strip's ground at home (what is under it in the titlebar's row, then its own paint).
    ground: Option<(Rect, Vec<Hsla>)>,
}

/// The full view's chat tab at home: its box, its look, and whether it is the one in front.
struct ChatTab {
    home: Rect,
    zone: Lead,
    title: String,
    lit: bool,
}

impl Shell {
    /// Whether the morph is drawn at `p` for the chat in front (pano_morph.rs `runs`): on the way,
    /// and to the end when its full view's chat tab rides to its window.
    pub(crate) fn morph_runs(&self, p: f32) -> bool {
        let panel = self.frame_for(&self.current).1;
        morph::runs(p, panel.open && panel.full)
    }

    /// Whether the chat's window has its header drawn by the morph this frame (the full view's
    /// chat tab riding to it), rather than by itself (`pano_frame`): the record of this very frame,
    /// on the way only.
    pub(crate) fn morph_carries_header(&self, front: &Front) -> bool {
        *front == self.current && self.panel.morph.p < 1. && self.panel.morph.tab(CHAT_TAB).is_some()
    }

    /// The full view's chat tab where the morph lands it in its window (`laid`, the chat's): its
    /// box on screen and its picture in the window's own frame. Drawn by the window at rest, and
    /// by a chat's window leaving in a crossing, so its header is the same from the morph's last
    /// frame on. None for a chat with no fixed zone (its header is `header::picture`) or a Bot's.
    /// Its title is measured in the window, as the morph measures it: never a header of another
    /// kind for a title the strip has not shaped yet (R2).
    pub(crate) fn chat_tab_landed(&self, front: &Front, laid: &crate::pano::Laid, window: &Window) -> Option<(Rect, AnyElement)> {
        if laid.id != CHAT_TAB || self.is_bot(front) {
            return None;
        }
        let (frame, panel) = self.frame_for(front);
        let chat = self.chat_tab_home(front, &frame.regions(), &panel, window)?;
        let glue = morph::Window { home: laid.home, grid: laid.grid, drawn: Some(laid.rect), head: 0., rides: true };
        let (rect, k) = morph::glued(chat.home, &glue, morph::CHAT_END, 1.);
        let face = chat_face(&chat);
        let local = Rect { x: rect.x - laid.rect.x, y: rect.y - laid.rect.y, ..rect };
        Some((rect, self.tab_picture(&face, local, k, 1., 1., self.pano_moving(), window)))
    }

    /// The full view's chat tab as the strip lays it at home (`strip_lead`).
    fn chat_tab_home(&self, front: &Front, regions: &Regions, panel: &Panel, window: &Window) -> Option<ChatTab> {
        let strip = regions.strip.filter(|_| panel.open)?;
        let caps = self.panel_caps(front, panel);
        let Plan { lead, chat_front, end, exit, .. } = plan(panel, caps);
        if !lead.iter().any(|c| c.act == Act::Chat) {
            return None;
        }
        let font = self.theme.font;
        let exit = exit.then(|| self.strip_exit_width(panel, strip.w, end.len(), window));
        let left = self.strip_inset(panel.full, panel.swapped);
        let title = self.chat_tab_title(front);
        let room = view_with(strip.w, end.len(), left, exit.map_or(0., |w| w - BUTTON)).w;
        let zone = lead_zone(left, room, self.panel.strip.whole(window, &title, false, font), lead.iter().any(|c| c.act == Act::View));
        let (x, width) = zone.chat;
        Some(ChatTab { home: Rect { x: strip.x + x, y: strip.y + TAB_Y, w: width, h: TAB_H }, zone, title, lit: chat_front })
    }

    /// The chat in front's chrome at `p` of the way (`presence`: a crossing chat's opacity), over
    /// the Panoramica's windows `hits` and those of a chat `leaving` in a crossing; the record of
    /// it kept for the checks (`panel.morph`).
    pub(crate) fn pano_morph(&mut self, p: f32, presence: f32, hits: &[crate::pano::Laid], leaving: &[crate::pano::Laid], window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let _ = cx;
        let Some((mut scene, shot)) = self.morph_scene(presence, hits, window) else {
            self.panel.morph = morph::Record::default();
            self.panel.grounded.clear();
            return Vec::new();
        };
        // R1 on what this frame draws: every page on screen, where it is drawn (a crossing's
        // shift and a glide in it), the chat leaving's and the windows closing among them.
        let page = |laid: &crate::pano::Laid| {
            let head = if laid.header.is_some() { crate::layout::HEADER * laid.scale } else { 0. };
            Rect { y: laid.rect.y + head, h: (laid.rect.h - head).max(0.), ..laid.rect }
        };
        let pages: Vec<(Option<String>, Rect)> = hits
            .iter()
            .filter(|laid| laid.opacity > 0.)
            .map(|laid| (Some(laid.id.clone()), page(laid)))
            .chain(leaving.iter().filter(|laid| laid.opacity > 0.).map(|laid| (None, page(laid))))
            .collect();
        scene.ground_riders(p, &pages, &mut self.panel.grounded);
        let record = scene.at(p);
        let out = self.morph_elements(&record, &scene, &shot, window);
        crate::motion::frame_log(|| {
            let band = scene.band;
            let riders = scene.tabs.iter().filter(|t| t.rides()).count();
            format!("  morph at {:.3} row {:.2} pills {} parts {} riders {}/{}", p, record.row_ink(band), record.pills(), record.items.len(), riders, scene.tabs.len())
        });
        self.panel.morph = record;
        out
    }

    /// The chrome of the chat in front as it rests at home, and the windows its parts go with:
    /// none for a Bot's (its screen is its own).
    pub(crate) fn morph_scene(&mut self, presence: f32, hits: &[crate::pano::Laid], window: &mut Window) -> Option<(Scene, Shot)> {
        let front = self.current.clone();
        if self.is_bot(&front) || self.bot_open() {
            return None;
        }
        let (frame, panel) = self.frame_for(&front);
        let regions = frame.regions();
        let workspace = regions.workspace;
        let mut scene = Scene { band: Rect { x: workspace.x, y: 0., w: workspace.w, h: crate::layout::HEADER }, presence, ..Scene::default() };
        let mut shot = Shot::default();
        // Its windows (not one on its way out), as the morph reads them: a crossing's shift and a
        // glide are in where each is drawn, its home and its grid are where it goes between.
        let windows: Vec<(String, morph::Window, usize)> = hits
            .iter()
            .filter(|hit| !hit.closing)
            .map(|hit| {
                let head = if hit.header.is_some() { crate::layout::HEADER } else { 0. };
                (hit.id.clone(), morph::Window { home: hit.home, grid: hit.grid, drawn: hit.travels.then_some(hit.rect), head, rides: false }, hit.grid_row)
            })
            .collect();
        self.morph_strip(&front, &regions, &panel, &windows, &mut scene, &mut shot, window);
        // The chat's header in its window (Split, Normal-Full): its own picture there.
        if !scene.tabs.iter().any(|tab| tab.id == CHAT_TAB) {
            scene.header = windows.iter().find(|(id, _, _)| id == CHAT_TAB).map(|(_, w, _)| *w);
        }
        scene.clip = shot.tab_clip;
        scene.settle_riders(&windows);
        let ink = &self.theme.panel;
        if let Some(edge) = regions.edge.filter(|_| panel.open) {
            scene.dividers.push(edge);
            shot.dividers.push(ink.edge);
        }
        if let Some(line) = regions.divider.filter(|_| panel.open && !panel.full) {
            scene.dividers.push(line);
            shot.dividers.push(ink.resizer);
        }
        // Split's hairline under the chat's header (veil.rs `header_hairlines`).
        let pose = ChatPose::of(&panel);
        if !self.frame.rail && pose.hairline() && !pose.full()
            && let Some(c) = regions.chat
        {
            scene.hairlines.push(Rect { x: c.x, y: c.y - 1., w: c.w, h: 1. });
        }
        if let Some(tile) = self.summary_tile(&front, hits) {
            scene.riepilogo = Some((tile.rect(self.summary_tile_height()), tile.scale, tile.opacity));
        }
        Some((scene, shot))
    }

    /// The strip of the chat in front, laid out as at home, into the scene.
    #[allow(clippy::too_many_arguments)]
    fn morph_strip(&mut self, front: &Front, regions: &Regions, panel: &Panel, windows: &[(String, morph::Window, usize)], scene: &mut Scene, shot: &mut Shot, window: &mut Window) {
        let target = self.remote_target(front);
        if target.is_none() && front.local().is_none() {
            return;
        }
        self.step_strip(window);
        let Some(strip) = regions.strip.filter(|_| panel.open) else { return };
        // The same layout as at home (`strip`): its key, plan, looks and springs.
        let key = front.local().map_or_else(|| front.text(), str::to_string);
        let theme = self.theme.clone();
        let caps = self.panel_caps(front, panel);
        let Plan { ids, front: front_at, lead: lead_controls, end, exit, .. } = plan(panel, caps);
        let exit = exit.then(|| self.strip_exit_width(panel, strip.w, end.len(), window));
        // The full view's fixed zone, where it is at home (`strip_lead`).
        let (left, _, _) = self.strip_lead(front, panel, &lead_controls, strip.w, end.len(), exit, window);
        let chat = self.chat_tab_home(front, regions, panel, window);
        let looks: Vec<Look> = panel.tabs.iter().map(|t| self.tab_look(t)).collect();
        let natural = front_at.map_or(0., |i| looks[i].natural(self.panel.strip.whole(window, &looks[i].title, looks[i].italic, theme.font)));
        let still = crate::motion::reduced_cached() || !self.in_sight();
        let pose = self.panel.strip.pose(&key, &ids, front_at, panel.full, strip.w, end.len(), left, exit, natural, regions.laid.is_some(), still);
        if pose.moving {
            window.request_animation_frame();
            self.panel.strip.stepped.get_or_insert_with(Instant::now);
        }
        let Pose { view, laid, glided, .. } = pose;
        let scroll = glided.scroll;
        let origin = strip.x + view.x;
        // What shows of the tabs: up to "+" once they scroll.
        let clip = if laid.overflow { laid.add } else { view.w };
        shot.tab_clip = Some(Rect { x: origin, y: 0., w: clip, h: crate::layout::HEADER });
        let active = panel.active.clone();
        let window_of = |id: &str, home: Rect| windows.iter().find(|(w, _, _)| w == id).map_or(morph::Window::still(home), |(_, w, _)| *w);
        // The chat's tab, fixed at the left whatever the tabs' scroll (it is the window's header
        // in the Panoramica), and the arrow after it.
        if let Some(chat) = chat {
            scene.tabs.push(morph::Tab { id: CHAT_TAB.to_string(), role: Role::Chat, home: chat.home, window: window_of(CHAT_TAB, chat.home) });
            shot.faces.insert(CHAT_TAB.to_string(), chat_face(&chat));
            if chat.lit {
                scene.pill = Some((CHAT_TAB.to_string(), chat.home));
            }
            if let (Some(x), Some(c)) = (chat.zone.restore, lead_controls.iter().find(|c| c.act == Act::View)) {
                scene.tools.push((c.id.to_string(), Rect { x: strip.x + x, y: strip.y + on_line(RESTORE), w: RESTORE, h: RESTORE }));
                shot.tools.insert(c.id.to_string(), Tool::Restore);
            }
        }
        for (i, id) in ids.iter().enumerate() {
            let (l, width, share) = glided.tabs[i];
            let x = l - scroll;
            if x + width <= 0. || x >= clip {
                continue;
            }
            let home = Rect { x: origin + x, y: strip.y + TAB_Y, w: width, h: TAB_H };
            let role = if Some(i) == front_at { Role::Front } else { Role::Behind };
            // A tab with no window of its own (one page for a paired chat's Subagenti) stays.
            scene.tabs.push(morph::Tab { id: id.clone(), role, home, window: window_of(id, home) });
            let tab = Some(panel.tabs[i].clone());
            let lit = active.as_deref() == Some(id.as_str());
            shot.faces.insert(id.clone(), Face { look: looks[i].clone(), tab, lit, titled: laid.places[i].titled, share, to: laid.places[i].width });
        }
        if let (Some((l, r)), Some(i)) = (glided.pill, front_at)
            && scene.tabs.iter().any(|t| t.id == ids[i])
        {
            scene.pill = Some((ids[i].clone(), Rect { x: origin + l - scroll, y: strip.y + TAB_Y, w: (r - l).max(0.), h: TAB_H }));
        }
        // The tools where they stand: "+" after the last tab, the controls at the strip's end.
        let button_y = strip.y + on_line(BUTTON);
        let add_at = match glided.tabs.last() {
            Some(&(l, w, _)) if !laid.overflow => l + w + GAP + ADD_AFTER - scroll,
            _ => laid.add,
        };
        scene.tools.push(("add".into(), Rect { x: origin + add_at, y: button_y, w: BUTTON, h: BUTTON }));
        shot.tools.insert("add".into(), Tool::Button { glyph: "plus", size: 13., on: false });
        let rule_x = strip.x + view.x + view.w + 2. * GAP;
        scene.tools.push(("rule".into(), Rect { x: rule_x, y: strip.y + on_line(RULE), w: 1., h: RULE }));
        shot.tools.insert("rule".into(), Tool::Rule);
        let mut at = rule_x + 1. + GAP;
        for c in &end {
            at += GAP;
            let (size, on) = match c.act {
                Act::Summary => (15., if c.change == Change::PinSummary { self.summary_switch_on(front) } else { self.panel.summary.transient() }),
                Act::View => (22., false),
                _ => (20., !panel.full),
            };
            match exit.filter(|_| c.act == Act::Fold) {
                Some(w) => {
                    scene.tools.push((c.id.to_string(), Rect { x: at, y: strip.y + on_line(TAB_H), w, h: TAB_H }));
                    shot.tools.insert(c.id.to_string(), Tool::Exit);
                    at += w;
                }
                None => {
                    scene.tools.push((c.id.to_string(), Rect { x: at, y: button_y, w: BUTTON, h: BUTTON }));
                    shot.tools.insert(c.id.to_string(), Tool::Button { glyph: c.glyph, size, on });
                    at += BUTTON;
                }
            }
        }
        // The strip's ground and its rule (`strip_frame`).
        let rail = self.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_none_or(|s| s.bots == BotsPlace::Rail);
        if !rail {
            scene.hairlines.push(Rect { x: strip.x, y: strip.y + STRIP - 1., w: strip.w, h: 1. });
        }
        // Under it, what is under it at home: the titlebar's row (chrome.rs `grounds`), then its
        // own paint, both the theme's (`BarInk::ground` is the Panoramica's, under them).
        let row = match theme.glass.sidebar {
            Some(fill) if theme.glass.translucent => theme.chrome.rail.opacity(fill),
            _ => theme.chrome.rail,
        };
        let own = match &theme.tab_bar {
            Paint::Solid(c) if c.a > 0. => Some(*c),
            Paint::Vertical(stops) => Some(Paint::Vertical(stops.clone()).solid()),
            _ => None,
        };
        shot.ground = Some((Rect { x: strip.x, y: strip.y, w: strip.w, h: STRIP }, std::iter::once(row).chain(own).collect()));
    }

    /// The record drawn, in its order: where they stand, the ground, the dividers and hairlines and
    /// the tools; cut to the strip as at home, the tabs that stay and their pill; free, the pill
    /// and the tabs riding with their windows and the chat's tab (the header is its window's, the
    /// chips the bar's).
    fn morph_elements(&self, record: &morph::Record, scene: &Scene, shot: &Shot, window: &Window) -> Vec<AnyElement> {
        let theme = &self.theme;
        let p = record.p;
        let moving = self.pano_moving();
        let mut out = Vec::new();
        let ground = morph::out(morph::TOOLS, p) * scene.presence;
        if let Some((r, grounds)) = shot.ground.as_ref().filter(|_| ground > 0.001) {
            for c in grounds {
                out.push(div().absolute().left(px(r.x)).top(px(r.y)).w(px(r.w)).h(px(r.h)).bg(*c).opacity(ground).into_any_element());
            }
        }
        let rides = |id: &str| scene.tabs.iter().find(|t| t.id == id).is_some_and(|t| t.rides());
        let pill_rides = scene.pill.as_ref().is_some_and(|(id, _)| rides(id));
        let (mut tools, mut stays, mut free) = (Vec::new(), Vec::new(), Vec::new());
        let mut divider = 0;
        for d in &record.items {
            if d.opacity <= 0.001 {
                if d.part == Part::Divider {
                    divider += 1;
                }
                continue;
            }
            let r = d.rect;
            match &d.part {
                Part::Chips | Part::Header | Part::Riepilogo => {}
                Part::Divider => {
                    let color = shot.dividers.get(divider).copied().unwrap_or(theme.panel.resizer);
                    divider += 1;
                    out.push(div().absolute().left(px(r.x)).top(px(r.y)).w(px(r.w)).h(px(r.h)).bg(color).opacity(d.opacity).into_any_element());
                }
                Part::Hairline => out.push(div().absolute().left(px(r.x)).top(px(r.y)).w(px(r.w)).h(px(r.h)).bg(theme.tabs.rule).opacity(d.opacity).into_any_element()),
                Part::Pill => {
                    let (surface, corners) = (theme.tab.clone(), theme.corners);
                    let group = if pill_rides { &mut free } else { &mut stays };
                    group.push(
                        div()
                            .absolute()
                            .left(px(r.x))
                            .top(px(r.y))
                            .w(px(r.w))
                            .h(px(r.h))
                            .opacity(d.opacity)
                            .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &surface, corners, w)).absolute().inset_0())
                            .into_any_element(),
                    );
                }
                Part::Tab { id, .. } => {
                    if let Some(face) = shot.faces.get(id) {
                        let group = if rides(id) { &mut free } else { &mut stays };
                        group.push(self.tab_picture(face, r, d.scale, d.opacity, p, moving, window));
                    }
                }
                Part::Tool(id) => {
                    if let Some(tool) = shot.tools.get(id) {
                        tools.push(tool_picture(tool, r, d.opacity, theme));
                    }
                }
            }
        }
        out.extend(tools);
        match shot.tab_clip {
            Some(clip) if !stays.is_empty() => out.push(
                div().absolute().left(px(clip.x)).top(px(clip.y)).w(px(clip.w)).h(px(clip.h)).overflow_hidden()
                    .child(div().absolute().left(px(-clip.x)).top(px(-clip.y)).children(stays)).into_any_element(),
            ),
            _ => out.extend(stays),
        }
        out.extend(free);
        out
    }

    /// A tab as a picture at `k` of its size, its box at `rect`: its mark, its title as cut at
    /// home, its "×" going first.
    #[allow(clippy::too_many_arguments)]
    fn tab_picture(&self, face: &Face, rect: Rect, k: f32, opacity: f32, p: f32, moving: bool, window: &Window) -> AnyElement {
        let theme = &self.theme;
        let k = k.max(0.01);
        let u = |v: f32| px(v * k);
        let ink = if face.lit { theme.tabs.active } else { theme.tabs.idle };
        let width = rect.w / k;
        let look = &face.look;
        // The chat's tab (no tab of the panel's: `chat_face`) ends as `chat_tab` draws it.
        let inner = width - TAB_LEFT - if face.tab.is_some() { TAB_RIGHT } else { CHAT_RIGHT };
        let close = face.tab.is_some() && face.lit && face.titled && inner > 51. && !(look.pinned && inner <= 80.);
        let end = if close { TAB_GAP + CLOSE } else { 0. };
        let room = inner - look.mark - TAB_GAP - end;
        let mark_x = mark_at(look.mark, width.min(face.to), face.share, 1.);
        let mark: AnyElement = match &face.tab {
            None => icon("chatBubble").size(u(18.)).color(if face.lit { theme.tabs.active } else { theme.tabs.icon }).into_any_element(),
            Some(tab) => self.tab_mark(tab, face.lit, k, theme),
        };
        let title = (face.share > 0.01 && room > 1.).then(|| self.panel.strip.cut(window, &look.title, room.max(0.), look.italic, theme.font));
        let virgin = face.tab.as_ref().filter(|t| crate::workspace::is_virgin(t)).map(|_| virgin_ink(face.lit, theme));
        let text = Type { size: crate::kit::text::moving_text(Type::TAB.size * k, moving), line: Type::TAB.line * k, ..Type::TAB };
        let going = morph::out(morph::CLOSE, p) * face.share * face.share;
        div()
            .absolute()
            .left(px(rect.x))
            .top(px(rect.y))
            .w(px(rect.w))
            .h(px(rect.h))
            .overflow_hidden()
            .opacity(opacity)
            .typeset(text, theme.font)
            .text_color(ink)
            .child(div().absolute().left(u(mark_x)).top_0().h(u(TAB_H)).flex().items_center().child(mark))
            .when_some(title, |d, title| {
                d.child(
                    div()
                        .absolute()
                        .left(u(mark_x + look.mark + TAB_GAP))
                        .top(u((TAB_H - Type::TAB.line) / 2.))
                        .w(u(room.max(0.)))
                        .h(u(Type::TAB.line))
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .opacity(if face.titled { face.share * face.share } else { face.share.powi(6) })
                        .when(look.italic, |d| d.italic())
                        .when_some(virgin, |d, ink| d.text_color(ink))
                        .child(title),
                )
            })
            .when(close && going > 0.001, |d| {
                d.child(
                    div().absolute().right(u(TAB_RIGHT)).top_0().h(u(TAB_H)).flex().items_center().opacity(going).child(
                        div().size(u(CLOSE)).flex().items_center().justify_center().text_color(theme.panel.close).child(icon("close").size(u(14.)).strokes(2.)),
                    ),
                )
            })
            .into_any_element()
    }
}

/// The full view's chat tab as a face: its bubble and its title, lit while it is in front.
fn chat_face(chat: &ChatTab) -> Face {
    let look = Look { title: chat.title.clone(), italic: false, mark: CHAT_MARK, pinned: false, state: None };
    let titled = chat.zone.titled;
    Face { look, tab: None, lit: chat.lit, titled, share: if titled { 1. } else { 0. }, to: chat.zone.chat.1 }
}

/// A tool as a picture where it stands, fading.
fn tool_picture(tool: &Tool, r: Rect, opacity: f32, theme: &Theme) -> AnyElement {
    let at = div().absolute().left(px(r.x)).top(px(r.y)).w(px(r.w)).h(px(r.h)).opacity(opacity);
    match tool {
        Tool::Rule => at.bg(theme.panel.tab_rule).into_any_element(),
        Tool::Button { glyph, size, on } => {
            let ink = &theme.panel;
            // The strip's circle (`strip_button`), its ground while it is on a circle too.
            let surface = round_surface(&ink.button_on, r.h);
            let corners = theme.corners;
            let glyph_el = match *glyph {
                "expandCorners" | "collapseCorners" => icon(glyph).size(px(*size)).strokes(1.45),
                _ => icon(glyph).size(px(*size)),
            };
            at.flex()
                .items_center()
                .justify_center()
                .rounded_full()
                .text_color(if *on { ink.button_hover } else { ink.button })
                .when(*on, |d| d.child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &surface, corners, w)).absolute().inset_0()))
                .child(div().relative().child(glyph_el))
                .into_any_element()
        }
        Tool::Exit => {
            let (surface, corners) = (theme.bot_pill.clone(), theme.corners);
            at.flex()
                .items_center()
                .when(r.w > TAB_H, |d| d.gap(px(EXIT_GAP)).pl(px(EXIT_LEFT)).pr(px(EXIT_RIGHT)))
                .when(r.w == TAB_H, |d| d.justify_center())
                .whitespace_nowrap()
                .typeset(Type::TAB, theme.font)
                .text_color(theme.tabs.active)
                .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &surface, corners, w)).absolute().inset_0())
                .child(div().relative().flex_none().child(icon("collapseCorners").size(px(EXIT_GLYPH)).strokes(1.45)))
                .when(r.w > TAB_H, |d| d.child(div().relative().flex_none().child(exit_label())))
                .into_any_element()
        }
        Tool::Restore => at.flex().items_center().justify_center().rounded_full().text_color(theme.panel.button).child(icon("chevronRight").size(px(RESTORE_GLYPH))).into_any_element(),
    }
}

/// A real shell, its chat `a` in each pose, the Panoramica's own spring driven frame by frame at
/// 120 Hz: every frame of the way, opening, closing, turned back half way and with another window
/// chosen, is drawn by `pano_morph` as `render` gates it (`morph_runs`) and read back from its record.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::helper::Helper;
    use crate::pano::{Laid, Pano};
    use crate::pano_morph::{Record, chips, out};
    use gpui::AppContext;
    use serde_json::{Value, json};
    use std::time::Duration;

    struct Blank;
    impl gpui::Render for Blank {
        fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement {
            gpui::div()
        }
    }

    fn model() -> crate::model::Model {
        let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
        let snapshot = json!({"conversations":[
            {"id":"a","title":"Alpha","provider":"demo","cwd":"/w","state":"completed","updatedAt":2},
            {"id":"b","title":"Beta","provider":"demo","cwd":"/w","state":"completed","updatedAt":1},
            {"id":"bot","title":"Bot","provider":"demo","cwd":"/w","state":"completed","updatedAt":3,"bot":{"name":"Ada","label":"Ada"}}
        ],"approvals":[],"defaultCwd":"/w","providers":[]});
        model.state.bootstrap(model.state.since(), serde_json::from_value(snapshot).unwrap());
        model
    }

    fn doc(a: Value) -> cadrega_core_client::WorkspaceState {
        doc2(a, json!({"open":false}))
    }

    fn doc2(a: Value, b: Value) -> cadrega_core_client::WorkspaceState {
        serde_json::from_value(json!({
            "tabs":[
                {"id":"t1","title":"Uno","type":"media","owner":"a"},
                {"id":"t2","title":"Due","type":"media","owner":"a"},
                {"id":"t3","title":"Tre","type":"media","owner":"a"},
                {"id":"tb","title":"Del Bot","type":"media","owner":"bot"}
            ],
            "layouts":{"a":a,"b":b,"bot":{"open":true,"view":"side","active":"tb"}}
        }))
        .unwrap()
    }

    fn solo() -> Value { json!({"open":false}) }
    fn split() -> Value { json!({"open":true,"view":"side","active":"t1"}) }
    fn full_tab(active: &str) -> Value { json!({"open":true,"view":"full","active":active}) }
    fn full_chat() -> Value { json!({"open":true,"view":"full","active":"chat"}) }
    fn riepilogo() -> Value { json!({"open":true,"view":"side","active":"t1","activity":true}) }

    fn with(layout: Value, f: impl FnOnce(&mut Shell, &mut Window, &mut Context<Shell>)) {
        let mut cx = gpui::TestAppContext::single();
        let window = cx.add_window(|_, _| Blank);
        let (helper, _wire) = Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        window
            .update(&mut cx, |_, window, cx| {
                shell.update(cx, |s, cx| {
                    s.model = Some(model());
                    s.frame.width = 1440.;
                    s.frame.height = 900.;
                    s.frame.rail = false;
                    s.frame.sidebar_open = true;
                    s.current = Front::here("a").unwrap();
                    s.workspace_revision = 1;
                    s.workspace_receive(doc(layout), 1, None);
                    f(s, window, cx);
                })
            })
            .unwrap();
    }

    fn set(s: &mut Shell, layout: Value) {
        s.workspace_revision += 1;
        let revision = s.workspace_revision;
        s.workspace_receive(doc(layout), revision, None);
    }

    const FRAME: Duration = Duration::from_micros(8333);

    /// A chat's windows `p` of the way, as `pano_windows` would draw them unshifted: each flown
    /// from home to its place in the grid, the chat's with its header.
    fn windows_of(s: &Shell, front: &Front, p: f32) -> Vec<Laid> {
        s.pano_layout(front).into_iter().map(|(id, home, grid, grid_row)| {
            let rect = home.lerp(grid, p);
            Laid {
                header: (id == CHAT_TAB).then(|| front.clone()),
                rect, id, home, grid, grid_row, radius: 0., opacity: 1., scale: rect.w / home.w.max(1.),
                row: None, closing: false, closable: false, travels: true,
            }
        }).collect()
    }

    fn test_windows(s: &Shell, p: f32) -> Vec<Laid> {
        windows_of(s, &s.current, p)
    }

    /// One frame as `render` draws it: the Riepilogo reconciled before layout, the spring stepped,
    /// the chrome drawn at its `p` while the morph runs, nothing of it past that.
    fn frame(s: &mut Shell, at: Instant, window: &mut Window, cx: &mut Context<Shell>) -> (f32, Record) {
        s.summary_reconcile(cx);
        let step = s.pano_for_test().as_mut().expect("the Panoramica shows").step(at);
        if s.morph_runs(step.p) {
            let _ = s.pano_morph(step.p, 1., &test_windows(s, step.p), &[], window, cx);
        } else {
            s.panel.morph = Record::default();
            s.panel.grounded.clear();
        }
        (step.p, s.panel.morph.clone())
    }

    /// The way of the spring: open until it rests (or until `turn` of the way, then back), then
    /// closed, `between` running once it is open.
    fn film(s: &mut Shell, turn: Option<f32>, window: &mut Window, cx: &mut Context<Shell>, between: impl FnOnce(&mut Shell)) -> Vec<(f32, Record)> {
        let mut at = Instant::now();
        *s.pano_for_test() = Some(Pano::opening(at));
        let mut frames = Vec::new();
        for _ in 0..240 {
            at += FRAME;
            let f = frame(s, at, window, cx);
            let p = f.0;
            frames.push(f);
            if turn.is_some_and(|t| p >= t) || s.pano_for_test().as_ref().is_some_and(|p| p.spring.resting(0.001)) {
                break;
            }
        }
        between(s);
        s.pano_for_test().as_mut().unwrap().retarget(0., at);
        for _ in 0..240 {
            at += FRAME;
            let f = frame(s, at, window, cx);
            let p = f.0;
            frames.push(f);
            if p <= 0. {
                break;
            }
        }
        frames
    }

    /// What may end or start with the morph: what the window draws then (the chips, the bar's; the
    /// window's own header; the full view's chat tab, then the window's, landed), and what is as
    /// good as gone (as `holds` counts a pop, over 30 %): the spring's frame past `WAY_END` cuts
    /// the last few hundredths of a fade.
    fn handed_over(d: &morph::Drawn) -> bool {
        matches!(d.part, Part::Chips | Part::Header | Part::Riepilogo | Part::Tab { role: Role::Chat, .. }) || d.opacity <= 0.3
    }

    /// What holds in every frame of every pose: the top row never empty, one pill at most, the chips
    /// in place on their curve, the tools on theirs, nothing of the chrome taking a press, and
    /// nothing gone from one frame to the next (no pop-out, no pop-in); past the way's end nothing
    /// of the morph is drawn or laid out, and what it held then is the window's.
    fn holds(s: &Shell, frames: &[(f32, Record)], name: &str) -> f32 {
        let band = Rect { x: s.frame_for(&s.current).0.regions().workspace.x, y: 0., w: s.frame_for(&s.current).0.regions().workspace.w, h: crate::layout::HEADER };
        assert!(frames.len() >= 20, "{name}: {} frames", frames.len());
        assert!(frames.first().unwrap().0 < 0.05 && frames.last().unwrap().0 == 0., "{name}: from home back home");
        let mut least: f32 = 1.;
        for (i, (p, r)) in frames.iter().enumerate() {
            if !s.morph_runs(*p) {
                assert_eq!(*r, Record::default(), "{name}: the morph drawn at rest, p {p:.3}");
                least = least.min(chips(*p));
                assert!(chips(*p) >= ROW_INK, "{name}: the chips alone at p {p:.3}");
                continue;
            }
            let ink = r.row_ink(band);
            least = least.min(ink);
            // The prototype calls the row empty below a chip at 12 % with nothing else in it
            // (panoramica-tab-morph.html `empty`); here it is the most ink of anything in the row's
            // band, whatever it is (a tab flying through it, the header, a tool, the chips).
            assert!(ink >= ROW_INK, "{name}: the top row is empty at p {p:.3} ({ink:.2})");
            assert!(r.pills() <= 1, "{name}: {} pills at p {p:.3}", r.pills());
            let c = r.find(&Part::Chips).expect("the chips");
            assert_eq!((c.opacity, c.rect), (chips(*p), band), "{name}: the chips at p {p:.3}, in place");
            for d in r.items.iter().filter(|d| matches!(d.part, Part::Tool(_))) {
                assert_eq!(d.opacity, out(morph::TOOLS, *p), "{name}: {:?} at p {p:.3}", d.part);
            }
            assert_eq!(r.hits(), usize::from(*p > 0.), "{name}: only the chips take a press");
            if let Some((_, next)) = frames.get(i + 1) {
                if next.items.is_empty() {
                    assert!(r.items.iter().all(handed_over), "{name}: something of the morph cut at its end, p {p:.3}");
                    continue;
                }
                for d in r.items.iter().filter(|d| d.opacity > 0.3) {
                    let after = next.items.iter().find(|n| n.part == d.part);
                    assert!(after.is_some_and(|n| n.opacity > 0.), "{name}: {:?} popped out after p {p:.3}", d.part);
                }
                for n in next.items.iter().filter(|n| n.opacity > 0.3) {
                    assert!(r.items.iter().any(|d| d.part == n.part && d.opacity > 0.), "{name}: {:?} popped in after p {p:.3}", n.part);
                }
            }
            if i > 0 && frames[i - 1].1.items.is_empty() {
                assert!(r.items.iter().all(handed_over), "{name}: something of the morph cut in at its start, p {p:.3}");
            }
        }
        eprintln!("{name}: least ink in the top row {least:.3} over {} frames", frames.len());
        least
    }

    /// The least the top row may hold at any frame of the way.
    const ROW_INK: f32 = 0.2;

    /// A tab's opacity at `p`: on its window's curve when it rides, with those behind where it stays.
    fn curve(scene: &Scene, id: &str, p: f32) -> f32 {
        let tab = scene.tabs.iter().find(|t| t.id == id).unwrap();
        if tab.rides() { tab.role.opacity(p) } else { out(morph::BEHIND, p) }
    }

    #[test]
    fn solo_chat_its_header_goes_with_its_window_and_the_row_is_never_empty() {
        with(solo(), |s, window, cx| {
            let frames = film(s, None, window, cx, |_| {});
            holds(s, &frames, "solo");
            for (_, r) in frames.iter().filter(|(p, _)| s.morph_runs(*p)) {
                assert_eq!(r.find(&Part::Header).map(|h| h.opacity), Some(1.), "the header is its window's, from the first frame");
                assert!(r.items.iter().all(|d| !matches!(d.part, Part::Tab { .. } | Part::Pill)), "no strip");
            }
            assert!(!s.morph_carries_header(&s.current));
        });
    }

    #[test]
    fn split_its_tabs_go_with_their_windows_the_pill_once_the_divider_and_hairline_fade() {
        with(split(), |s, window, cx| {
            let frames = film(s, None, window, cx, |_| {});
            holds(s, &frames, "split");
            let (scene, _) = s.morph_scene(1., &test_windows(s, 0.), window).unwrap();
            let (_, home) = &frames[0];
            assert!(home.tab("t1").is_some_and(|t| matches!(t.part, Part::Tab { role: Role::Front, .. })));
            assert!(home.tab("t2").is_some_and(|t| matches!(t.part, Part::Tab { role: Role::Behind, .. })));
            assert_eq!(home.pills(), 1, "the pill under the tab in front");
            let t1 = scene.tabs.iter().find(|t| t.id == "t1").unwrap();
            assert!(t1.rides(), "the tab in front, in the first row, rides with its window");
            for (p, r) in frames.iter().filter(|(p, _)| s.morph_runs(*p)) {
                for id in ["t1", "t2", "t3"] {
                    assert_eq!(r.tab(id).unwrap().opacity, curve(&scene, id, *p), "{id} at p {p:.3}");
                }
                assert_eq!(r.pills(), usize::from(out(morph::PILL, *p) > 0.));
                for d in r.items.iter().filter(|d| d.part == Part::Divider) {
                    assert_eq!(d.opacity, out(morph::DIVIDER, *p));
                }
                for d in r.items.iter().filter(|d| d.part == Part::Hairline) {
                    assert_eq!(d.opacity, out(morph::HAIRLINE, *p));
                }
                assert_eq!(r.find(&Part::Header).map(|h| h.opacity), Some(1.));
            }
            assert!(home.find(&Part::Divider).is_some(), "the split's divider is drawn on the way");
            // At the end of its way the tab rides over its window, at its scale, never on its page.
            let (scene, _) = s.morph_scene(1., &test_windows(s, 1.), window).unwrap();
            let t1 = scene.tabs.iter().find(|t| t.id == "t1").unwrap();
            let (end, k) = morph::glued(t1.home, &t1.window, morph::tab_end(t1.home.h), 1.);
            assert!(k < 1. && end.y + end.h <= t1.window.grid.y + 1e-3);
        });
    }

    #[test]
    fn the_chats_tab_stays_fixed_at_the_left_however_far_the_tabs_scroll() {
        with(full_tab("t3"), |s, window, cx| {
            let mut workspace = doc(full_tab("t3"));
            let template = workspace.tabs[0].clone();
            for index in 0..40 {
                let mut tab = template.clone();
                tab.id = format!("extra-{index}");
                workspace.tabs.push(tab);
            }
            s.workspace_receive(workspace, 2, None);
            let hits = test_windows(s, 0.1);
            s.pano_morph(0.1, 1., &hits, &[], window, cx);
            let home = |s: &mut Shell, window: &mut Window| {
                let (scene, _) = s.morph_scene(1., &hits, window).unwrap();
                let chat = scene.tabs.iter().find(|t| t.id == CHAT_TAB).map(|t| t.home);
                let first = scene.tabs.iter().find(|t| t.id != CHAT_TAB).map(|t| (t.id.clone(), t.home.x));
                // Whatever is cut by the strip's view at home stays where it is.
                let clip = scene.clip.unwrap();
                for t in scene.tabs.iter().filter(|t| t.role != Role::Chat) {
                    if t.home.x < clip.x - 0.5 || t.home.x + t.home.w > clip.x + clip.w + 0.5 {
                        assert!(!t.rides(), "{} cut at home, riding", t.id);
                    }
                }
                (chat, first)
            };
            let (before, first_before) = home(s, window);
            s.panel.strip.scroll.insert("a".into(), 4000.);
            s.pano_morph(0.1, 1., &hits, &[], window, cx);
            let (after, first_after) = home(s, window);
            assert!(before.is_some() && before == after, "the chat's tab never scrolls: {before:?} → {after:?}");
            assert_ne!(first_before, first_after, "the tabs between scrolled");
            assert!(s.panel.morph.tab(CHAT_TAB).is_some());
            assert!(s.morph_carries_header(&s.current), "the chat's tab is still the window's header");
            assert!(s.panel.morph.find(&Part::Header).is_none(), "drawn once");
        });
    }

    #[test]
    fn full_view_with_many_tabs_the_chats_tab_becomes_its_cards_header_and_never_fades() {
        with(full_chat(), |s, window, cx| {
            let frames = film(s, None, window, cx, |_| {});
            holds(s, &frames, "full, the chat in front");
            let (scene, _) = s.morph_scene(1., &test_windows(s, 0.), window).unwrap();
            for (p, r) in frames.iter().filter(|(p, _)| s.morph_runs(*p)) {
                let chat = r.tab(CHAT_TAB).expect("the chat's tab, every frame of the way");
                assert_eq!(chat.opacity, 1., "at p {p:.3}");
                assert!(r.find(&Part::Header).is_none(), "no second header");
                for id in ["t1", "t2", "t3"] {
                    assert_eq!(r.tab(id).unwrap().opacity, curve(&scene, id, *p));
                }
            }
            // At rest open, the chat's tab is in its window's header band, at its scale.
            let (scene, _) = s.morph_scene(1., &test_windows(s, 1.), window).unwrap();
            let chat = scene.tabs.iter().find(|t| t.id == CHAT_TAB).unwrap();
            let (end, k) = morph::glued(chat.home, &chat.window, morph::CHAT_END, 1.);
            let grid = chat.window.grid;
            assert!(end.y >= grid.y && end.y + end.h <= grid.y + crate::layout::HEADER * k + 1e-3, "{end:?} in {grid:?}");
        });
        with(full_tab("t2"), |s, window, cx| {
            let frames = film(s, None, window, cx, |_| {});
            let least = holds(s, &frames, "full, a tab in front");
            assert!(least >= ROW_INK);
            let (scene, _) = s.morph_scene(1., &test_windows(s, 0.), window).unwrap();
            for (p, r) in frames.iter().filter(|(p, _)| s.morph_runs(*p)) {
                assert_eq!(r.tab(CHAT_TAB).unwrap().opacity, 1.);
                assert_eq!(r.tab("t2").unwrap().opacity, curve(&scene, "t2", *p));
                assert!(r.find(&Part::Tool("view".into())).is_some() || r.items.iter().any(|d| matches!(&d.part, Part::Tool(id) if id != "add" && id != "rule")), "the strip's end controls, «Esci» among them");
            }
        });
    }

    #[test]
    fn the_header_is_drawn_once_by_one_owner() {
        for (name, layout) in [("solo", solo()), ("split", split()), ("full, the chat", full_chat()), ("full, a tab", full_tab("t2"))] {
            with(layout, |s, window, cx| {
                let full = s.frame_for(&s.current).1.full;
                let mut at = Instant::now();
                *s.pano_for_test() = Some(Pano::opening(at));
                let mut last: Option<Rect> = None;
                for i in 0..480 {
                    at += FRAME;
                    if i == 240 {
                        s.pano_for_test().as_mut().unwrap().retarget(0., at);
                    }
                    let (p, r) = frame(s, at, window, cx);
                    // One owner: the morph's chat tab on the way, or the window's own header.
                    let by_morph = r.tab(CHAT_TAB).is_some_and(|t| t.opacity > 0.);
                    let by_window = !s.morph_carries_header(&s.current);
                    assert!(by_morph != by_window, "{name}: at p {p:.3} the header drawn {} times", u8::from(by_morph) + u8::from(by_window));
                    assert_eq!(by_morph, full && p < 1., "{name}: at p {p:.3}");
                    let laid = test_windows(s, p).into_iter().find(|l| l.id == CHAT_TAB).unwrap();
                    let landed = s.chat_tab_landed(&s.current.clone(), &laid, window).map(|(r, _)| r);
                    assert_eq!(landed.is_some(), full, "{name}: the landed tab is the full view's");
                    if p == 1. {
                        // At rest the window draws the tab where the morph lands it.
                        let (scene, _) = s.morph_scene(1., &test_windows(s, 1.), window).unwrap();
                        if let Some(chat) = scene.tabs.iter().find(|t| t.id == CHAT_TAB) {
                            let (end, _) = morph::glued(chat.home, &chat.window, morph::CHAT_END, 1.);
                            let got = landed.unwrap();
                            for (a, b) in [(got.x, end.x), (got.y, end.y), (got.w, end.w), (got.h, end.h)] {
                                assert!((a - b).abs() <= 0.5, "{name}: landed {got:?}, the morph's end {end:?}");
                            }
                            // And no jump from the morph's last frame to it.
                            if let Some(before) = last {
                                assert!((before.x - got.x).abs() < 2. && (before.y - got.y).abs() < 2. && (before.w - got.w).abs() < 2., "{name}: {before:?} → {got:?}");
                            }
                        }
                    }
                    last = r.tab(CHAT_TAB).map(|t| t.rect).or(landed);
                    if p <= 0. && i > 240 {
                        break;
                    }
                }
            });
        }
    }

    #[test]
    fn a_leaving_full_view_chat_keeps_the_same_header() {
        let mut cx = gpui::TestAppContext::single();
        let window = cx.add_window(|_, _| Blank);
        let (helper, _wire) = Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        window
            .update(&mut cx, |_, window, cx| {
                shell.update(cx, |s, cx| {
                    s.model = Some(model());
                    (s.frame.width, s.frame.height, s.frame.rail, s.frame.sidebar_open) = (1440., 900., false, true);
                    let (a, b) = (Front::here("a").unwrap(), Front::here("b").unwrap());
                    s.current = a.clone();
                    s.workspace_revision = 1;
                    s.workspace_receive(doc2(full_chat(), split()), 1, None);
                    // Open, the full view's chat tab rides to its window and lands there.
                    let frames = film_open(s, window, cx);
                    assert!(frames.iter().any(|(p, r)| *p < 1. && r.tab(CHAT_TAB).is_some()));
                    let laid = windows_of(s, &a, 1.).into_iter().find(|l| l.id == CHAT_TAB).unwrap();
                    assert!(!s.morph_carries_header(&a), "at rest the window draws it");
                    let rest = s.chat_tab_landed(&a, &laid, window).map(|(r, _)| r).expect("its landed tab");
                    // Another chat chosen: `a` leaves in a crossing, still with the same header.
                    s.current = b.clone();
                    let coming = windows_of(s, &b, 1.);
                    let _ = s.pano_morph(1., 0.4, &coming, &[], window, cx);
                    assert!(!s.morph_carries_header(&a), "the leaving chat's header is its window's");
                    let leaving = s.chat_tab_landed(&a, &laid, window).map(|(r, _)| r);
                    assert_eq!(leaving, Some(rest), "the same header, no swap");
                    // Shifted by the crossing, the tab goes with its window.
                    let shifted = Laid { rect: laid.rect.offset(-60., 0.), ..windows_of(s, &a, 1.).into_iter().find(|l| l.id == CHAT_TAB).unwrap() };
                    let moved = s.chat_tab_landed(&a, &shifted, window).map(|(r, _)| r).unwrap();
                    assert!((moved.x - (rest.x - 60.)).abs() < 0.5 && (moved.y - rest.y).abs() < 0.5);
                })
            })
            .unwrap();
    }

    /// R2 for a title the strip has not shaped (spaces restored at launch, a title generated while
    /// the Panoramica rests, its widths' cache started again): at rest the window draws the full
    /// view's chat tab where it landed, never `header::picture`, and the first frame closing draws
    /// it from that same place, by the morph.
    #[test]
    fn a_title_never_shaped_lands_and_leaves_as_the_same_header() {
        with(full_chat(), |s, window, cx| {
            let frames = film_open(s, window, cx);
            assert_eq!(frames.last().unwrap().0, 1.);
            let front = s.current.clone();
            let laid = test_windows(s, 1.).into_iter().find(|l| l.id == CHAT_TAB).unwrap();
            s.panel.strip.cuts.borrow_mut().clear();
            assert!(!s.morph_carries_header(&front), "at rest the window draws it");
            let rest = s.chat_tab_landed(&front, &laid, window).map(|(r, _)| r).expect("landed with no widths kept");
            s.panel.strip.cuts.borrow_mut().clear();
            let mut at = s.pano_for_test().as_ref().unwrap().last;
            s.pano_for_test().as_mut().unwrap().retarget(0., at);
            at += FRAME;
            let (p, r) = frame(s, at, window, cx);
            assert!(p < 1. && s.morph_carries_header(&front), "the morph carries it from the first frame closing");
            let first = r.tab(CHAT_TAB).expect("the chat tab").rect;
            for (a, b) in [(first.x, rest.x), (first.y, rest.y), (first.w, rest.w), (first.h, rest.h)] {
                assert!((a - b).abs() < 2., "landed {rest:?}, first frame closing {first:?}");
            }
        });
    }

    /// A chat whose tabs are hidden (its panel closed) is laid out in the Panoramica at its whole
    /// column (`pano_windows`), and its timeline is pictured at that same size: never at the
    /// width it would have beside its tabs, which no picture taken of it would ever fit.
    #[test]
    fn a_chat_with_its_tabs_hidden_is_pictured_at_its_windows_size() {
        with(solo(), |s, _, _| {
            let a = s.current.clone();
            let (frame, panel) = s.frame_for(&a);
            assert!(!panel.open && !panel.tabs.is_empty(), "tabs, hidden");
            let whole = crate::layout::Frame { panel_open: false, ..frame }.regions().chat.unwrap();
            let beside = crate::layout::Frame { panel_open: true, ..frame }.regions().chat.unwrap();
            assert!(beside.w + 1. < whole.w);
            assert_eq!(s.pano_home(&a).2, whole, "its window's home");
            assert_eq!(s.pano_timeline_size(&a).0, whole.w, "pictured at its window's width");
            // Open beside its tabs, it is pictured beside them.
            set(s, split());
            let beside = s.frame_for(&a).0.regions().chat.unwrap();
            assert_eq!(s.pano_timeline_size(&a).0, beside.w);
        });
    }

    /// The way open only, to rest.
    fn film_open(s: &mut Shell, window: &mut Window, cx: &mut Context<Shell>) -> Vec<(f32, Record)> {
        let mut at = Instant::now();
        *s.pano_for_test() = Some(Pano::opening(at));
        let mut frames = Vec::new();
        for _ in 0..240 {
            at += FRAME;
            frames.push(frame(s, at, window, cx));
            if frames.last().unwrap().0 == 1. {
                break;
            }
        }
        frames
    }

    #[test]
    fn turned_back_half_way_it_plays_back_from_where_it_is() {
        with(split(), |s, window, cx| {
            let frames = film(s, Some(0.5), window, cx, |_| {});
            holds(s, &frames, "turned back");
            let top = frames.iter().map(|(p, _)| *p).fold(0., f32::max);
            assert!(top > 0.45 && top < 0.8, "turned back at {top:.3}");
            for pair in frames.windows(2) {
                assert!((pair[1].0 - pair[0].0).abs() < 0.12, "no jump in the way: {:.3} → {:.3}", pair[0].0, pair[1].0);
                let ((_, a), (_, b)) = (&pair[0], &pair[1]);
                for d in &a.items {
                    if let Some(n) = b.items.iter().find(|n| n.part == d.part) {
                        assert!((n.opacity - d.opacity).abs() < 0.35, "{:?} jumped in opacity", d.part);
                        assert!((n.rect.x - d.rect.x).abs() < 120. && (n.rect.y - d.rect.y).abs() < 120., "{:?} jumped: {:?} → {:?}", d.part, d.rect, n.rect);
                    }
                }
            }
            // At the same `p`, the same frame, going or coming back.
            for (p, r) in frames.iter().filter(|(_, r)| !r.items.is_empty()) {
                let (scene, _) = s.morph_scene(1., &test_windows(s, *p), window).unwrap();
                assert_eq!(&scene.at(*p), r, "at p {p:.3}");
            }
        });
    }

    #[test]
    fn another_window_chosen_the_pill_and_the_tab_in_front_come_home_with_it() {
        with(full_tab("t1"), |s, window, cx| {
            let frames = film(s, None, window, cx, |s| set(s, full_tab("t3")));
            holds(s, &frames, "another window chosen");
            let (_, last) = frames.last().unwrap();
            assert!(matches!(last.tab("t3").unwrap().part, Part::Tab { role: Role::Front, .. }), "t3 lands in front");
            assert!(matches!(last.tab("t1").unwrap().part, Part::Tab { role: Role::Behind, .. }));
            let (scene, _) = s.morph_scene(1., &test_windows(s, 1.), window).unwrap();
            assert_eq!(scene.pill.as_ref().map(|(id, _)| id.as_str()), Some("t3"), "the pill under the window chosen, once");
        });
    }

    #[test]
    fn a_narrow_chat_picture_carries_no_tucked_card_and_a_wide_one_carries_it_beside_the_rows() {
        with(riepilogo(), |s, _, cx| {
            s.frame.sidebar = 320.;
            s.panel_width = Some(378.);
            for width in [469., 733., 740., 741., 951.] {
                s.frame.width = s.frame.sidebar + width + crate::layout::DIVIDER + 378.;
                s.summary_reconcile(cx);
                let (_, _, home) = s.pano_home(&s.current);
                assert_eq!(home.w, width);
                let (reader, _) = s.pano_timeline_size(&s.current);
                for progress in [0., 0.5, 1.] {
                    let grid = test_windows(s, progress);
                    let chat = grid.iter().find(|t| t.id == CHAT_TAB).unwrap();
                    let tile = s.summary_tile(&s.current, &grid);
                    if width < 741. {
                        // Tucked at home: none over the narrow chat's rows, which keep the column.
                        assert!(tile.is_none(), "{width}: no pinned card on a narrow chat");
                        assert_eq!(reader, width);
                        continue;
                    }
                    let tile = tile.expect("pinned beside the rows");
                    let card = tile.rect(1900.);
                    let inset = crate::poses::SUMMARY_INSET * tile.scale;
                    assert!((chat.rect.x + chat.rect.w - inset - card.x - card.w).abs() < 0.01);
                    assert!((card.w - crate::poses::SUMMARY_W * tile.scale).abs() < 0.01);
                    assert!(card.x >= chat.rect.x + (reader + 10.) * tile.scale - 0.01, "{width}: beside the rows, never over them");
                }
            }
            // The switch's card, opened over a narrow chat, rides in its picture at its one width.
            s.frame.width = s.frame.sidebar + 620. + crate::layout::DIVIDER + 378.;
            s.summary_reconcile(cx);
            s.press_summary(cx);
            let grid = test_windows(s, 1.);
            assert!(s.summary_tile(&s.current, &grid).is_some_and(|t| (t.rect(1.).w - crate::poses::SUMMARY_W * t.scale).abs() < 0.01));
        });
    }

    #[test]
    fn the_full_chat_picture_does_not_lose_a_point_at_the_summary_breakpoint() {
        let mut layout = full_chat();
        layout["activity"] = json!(true);
        with(layout, |s, _, cx| {
            s.frame.sidebar = 320.;
            s.frame.width = s.frame.sidebar + 741.;
            s.summary_reconcile(cx);
            let (reader, _) = s.pano_timeline_size(&s.current);
            assert_eq!(reader, 360., "the chat still fits beside its summary");
            for progress in [0., 0.5, 1.] {
                let grid = test_windows(s, progress);
                let chat = grid.iter().find(|t| t.id == CHAT_TAB).unwrap();
                let tile = s.summary_tile(&s.current, &grid).unwrap();
                assert!((tile.x - chat.rect.x - (reader + 10.) * tile.scale).abs() < 0.01);
            }
        });
    }

    #[test]
    fn the_riepilogo_rides_in_the_chat_and_comes_back_without_a_new_opening() {
        with(riepilogo(), |s, window, cx| {
            s.frame.width = 1800.;
            s.summary_reconcile(cx);
            let opened = s.panel.summary.opened();
            assert!(s.panel.summary.target().is_some());
            let frames = film(s, None, window, cx, |_| {});
            holds(s, &frames, "with the Riepilogo");
            for (p, r) in frames.iter().filter(|(p, _)| s.morph_runs(*p)) {
                let riep = r.find(&Part::Riepilogo).expect("shown or held, every frame of the way");
                let tile = test_windows(s, *p).into_iter().find(|t| t.id == CHAT_TAB).unwrap();
                assert_eq!((riep.opacity, riep.scale, riep.hit), (tile.opacity, tile.scale, false));
                let inset = tile.rect.x + tile.rect.w - (riep.rect.x + riep.rect.w);
                assert!((inset - crate::poses::SUMMARY_INSET * tile.scale).abs() < 0.01);
                assert!(riep.rect.y > tile.rect.y && riep.rect.y + riep.rect.h <= tile.rect.y + tile.rect.h);
            }
            assert!(s.summary_tile(&s.current, &test_windows(s, 1.)).is_some());
            assert!(s.activity_open(&s.current), "its pin is kept");
            s.summary_reconcile(cx);
            assert!(s.panel.summary.target().is_some(), "back home it shows");
            assert_eq!(s.panel.summary.opened(), opened, "where it was: no new opening");
        });
    }

    #[test]
    fn only_the_pinned_chat_carries_a_summary_in_a_grid_crossing() {
        with(riepilogo(), |s, _, cx| {
            s.frame.width = 1800.;
            let a = s.current.clone();
            let b = Front::here("b").unwrap();
            s.workspace_receive(doc2(riepilogo(), solo()), 2, None);
            s.summary_reconcile(cx);
            let mut first = windows_of(s, &a, 1.);
            let other = windows_of(s, &b, 1.);
            let tile = s.summary_tile(&a, &first).unwrap();
            assert!(s.summary_tile(&b, &other).is_none());
            assert!(s.summary_tile(&a, &other).is_none(), "cannot lend a card to a different owner");
            s.current = b.clone();
            s.summary_reconcile(cx);
            let chat = first.iter_mut().find(|t| t.id == CHAT_TAB).unwrap();
            chat.rect = chat.rect.offset(-71., 53.);
            chat.opacity = 0.42;
            let moved = s.summary_tile(&a, &first).unwrap();
            assert_eq!(moved.opacity, 0.42);
            assert!((moved.x - tile.x + 71.).abs() < 0.01 && (moved.y - tile.y - 53.).abs() < 0.01);
            assert!(s.summary_tile(&b, &other).is_none(), "the incoming chat stays closed");
            s.workspace_receive(doc2(split(), json!({"open":false,"activity":true})), 3, None);
            assert!(s.summary_tile(&a, &first).is_none());
            assert!(s.summary_tile(&b, &other).is_some());
            first.retain(|t| t.id != CHAT_TAB);
            assert!(s.summary_tile(&b, &first).is_none(), "never on media or a tool");
        });
    }

    #[test]
    fn a_bots_screen_has_no_morph_and_its_windows_keep_their_headers() {
        with(split(), |s, window, cx| {
            s.current = Front::here("bot").unwrap();
            let hits = test_windows(s, 0.5);
            assert!(s.morph_scene(1., &hits, window).is_none());
            assert!(!s.morph_carries_header(&s.current));
            *s.pano_for_test() = Some(Pano::opening(Instant::now()));
            assert!(s.pano_morph(0.5, 1., &hits, &[], window, cx).is_empty());
            assert_eq!(s.panel.morph, Record::default());
            let chat = hits.iter().find(|l| l.id == CHAT_TAB).unwrap();
            assert!(s.chat_tab_landed(&s.current.clone(), chat, window).is_none(), "its own header");
        });
    }

    #[test]
    fn a_wide_sidebar_in_the_smallest_window_leaves_room_for_all_three_zones() {
        with(full_tab("t2"), |s, window, _| {
            s.frame.width = 800.;
            s.frame.sidebar = crate::layout::SIDEBAR_MAX;
            s.frame.rail = true;
            let (scene, _) = s.morph_scene(1., &[], window).unwrap();
            let tool = |id: &str| scene.tools.iter().find(|(key, _)| key == id).unwrap().1;
            let (arrow, add, summary, exit) = (tool("tools-view"), tool("add"), tool("tools-env"), tool("tools-split"));
            assert!(arrow.x + arrow.w <= add.x && add.x + add.w <= summary.x);
            assert!(summary.x + summary.w <= exit.x && exit.x + exit.w <= s.frame.width);
        });
    }

    #[test]
    fn with_reduce_motion_it_is_at_either_end_at_once() {
        with(full_tab("t2"), |s, window, cx| {
            crate::motion::reduced_for_test(true);
            let at = Instant::now();
            *s.pano_for_test() = Some(Pano::opening(at));
            let (p, open) = frame(s, at + FRAME, window, cx);
            assert_eq!(p, 1., "open at the first frame");
            assert_eq!(open, Record::default(), "nothing of the way drawn: at rest at once");
            assert_eq!(chips(p), 1.);
            assert!(!s.morph_carries_header(&s.current));
            s.pano_for_test().as_mut().unwrap().retarget(0., at + FRAME);
            let (p, home) = frame(s, at + FRAME * 2, window, cx);
            crate::motion::reduced_for_test(false);
            assert_eq!(p, 0., "home at the next");
            assert_eq!(home.tab("t2").unwrap().opacity, 1.);
            let at_home = s.morph_scene(1., &test_windows(s, 0.), window).unwrap().0.tabs.iter().find(|t| t.id == "t2").unwrap().home;
            let drawn = home.tab("t2").unwrap().rect;
            assert!((drawn.x - at_home.x).abs() < 1e-3 && (drawn.y - at_home.y).abs() < 1e-3 && (drawn.w - at_home.w).abs() < 1e-3, "in its place at once: {drawn:?} {at_home:?}");
            assert_eq!(home.find(&Part::Chips).unwrap().opacity, 0.);
            assert_eq!(home.pills(), 1);
        });
    }

    #[test]
    fn a_crossing_chat_brings_its_chrome_at_its_presence() {
        with(split(), |s, window, cx| {
            let hits = test_windows(s, 0.3);
            for presence in [0., 0.4, 1.] {
                let _ = s.pano_morph(0.3, presence, &hits, &[], window, cx);
                let r = s.panel.morph.clone();
                assert_eq!(r.find(&Part::Chips).unwrap().opacity, chips(0.3), "the chips are the bar's");
                assert_eq!(r.find(&Part::Header).unwrap().opacity, presence);
                let (scene, _) = s.morph_scene(presence, &hits, window).unwrap();
                for id in ["t1", "t2", "t3"] {
                    assert_eq!(r.tab(id).unwrap().opacity, curve(&scene, id, 0.3) * presence, "{id} at {presence}");
                }
                for d in r.items.iter().filter(|d| matches!(d.part, Part::Divider | Part::Hairline | Part::Tool(_) | Part::Pill)) {
                    assert!(d.opacity <= presence + 1e-6, "{:?} over its presence", d.part);
                }
            }
        });
    }
}
