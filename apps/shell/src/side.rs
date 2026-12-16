//! A side chat, natively (docs/shell.md, "The side chat"): a `chat` tab of the panel shows its
//! conversation beside the chat in front, with the native timeline and a composer of its own,
//! under a header of its own. It is how a chat an agent started opens (docs/orchestra.md): the
//! starter stays in front, its started chat at the right, live, with its own agents' rows.
//!
//! - **Its timeline** is a second `NativeTimeline` (timeline/native.rs), with its own
//!   connection to the core: the core sends a chat's records and its executions only to a
//!   connection that reads it (packages/core/src/server.ts), so the side chat's stream reads
//!   the side chat, and the main one the chat in front. For that timeline the side chat is its
//!   chat in front: its rows, its agents and their marks, the wait line, the answers streaming.
//! - **Its composer** is a second page of the composer surface (`composer:side`), told one
//!   chat, the side chat, as its chat in front (the height protocol of column.rs, one slot).
//! - **At rest.** Only a side chat in sight costs anything. Out of sight (another tab in front,
//!   the panel closed, another chat in front), its timeline sleeps at once (its stream reads no
//!   chat and asks for no frame), its composer's page closes `PAGE_KEPT` later, and its
//!   timeline is let go `TIMELINE_KEPT` later. Two one-shot timers, no polling.
//! - **In the Panoramica** every side chat of the panel shows by a picture of its timeline
//!   (side_pictures.rs). One at work keeps a timeline of its own there too (a `Lens`), quiet:
//!   it is followed as at home and pictured again as it writes, at the Panoramica's pace. One
//!   at rest is pictured once, from the screen or by the camera, and has no timeline.
use crate::column::intersect;
use crate::kit::fonts::Tracking;
use crate::kit::icon;
use crate::kit::text::Typeset;
use crate::motion::Rect;
use crate::protocol::{Band, SurfaceQuery};
use crate::shell::Shell;
use crate::sidebar::style::kind;
use crate::surfaces::Place;
use crate::timeline::layout::Rect as TRect;
use crate::timeline::native::{Event, NativeTimeline};
use crate::timeline::pictures::Take;
use crate::tips::{Tip, tipped};
use cocoa::base::id;
use gpui::{AnyElement, AppContext, ClickEvent, Context, Entity, InteractiveElement, IntoElement, ParentElement, StatefulInteractiveElement, Styled, Window, div, linear_color_stop, linear_gradient, prelude::FluentBuilder, px};
use std::time::{Duration, Instant};

/// The side chat's composer: a page of the composer surface of its own.
pub const SIDE_COMPOSER: &str = "composer:side";
/// The side chat's header, at the top of its tab's body.
pub const SIDE_HEADER: f32 = 44.;
/// Out of sight this long, its composer's page closes (a tab looked at and back keeps it).
const PAGE_KEPT: Duration = Duration::from_secs(10);
/// Out of sight this long, its timeline is let go (with its connection).
const TIMELINE_KEPT: Duration = Duration::from_secs(120);

/// Where the side chat shows this frame: its tab's body in the panel of the chat in front.
#[derive(Clone, Debug)]
pub struct SidePlace {
    pub chat: String,
    pub body: Rect,
    pub opacity: f32,
}


/// A side chat's own timeline: live in sight, or followed in the Panoramica while it works
/// (side_pictures.rs). Each has its connection to the core, reading its chat alone.
pub struct Lens {
    pub chat: String,
    pub entity: Entity<NativeTimeline>,
    /// When it was last asked for: past their room (the side chat in sight and as many as the
    /// Panoramica follows) the asleep one asked for longest ago goes.
    pub used: Instant,
    /// When a picture of it was last asked, followed in the Panoramica.
    pub pictured: Option<Instant>,
    /// It asked the window for a frame (a page answered, a picture was read) since it was
    /// last stepped.
    pub stale: bool,
    /// Since when it is asleep: neither in sight nor followed.
    pub(crate) asleep: Option<Instant>,
}

#[derive(Default)]
pub struct Side {
    pub(crate) watch: crate::column::FooterWatch,
    /// The side chats' timelines, and the chat of the one in sight.
    pub(crate) lenses: Vec<Lens>,
    pub(crate) chat: String,
    /// The timeline that lays chats out for their pictures alone (timeline/native/camera.rs),
    /// never in sight, and since when it has had none to take.
    pub(crate) camera: Option<Entity<NativeTimeline>>,
    camera_idle: Option<Instant>,
    /// This frame's place (`place_home` sets it).
    pub(crate) place: Option<SidePlace>,
    /// Actual scrolling bounds this frame, including the optional conversation header inset.
    pub(crate) top_fade: Option<(crate::poses::TopFade, f32)>,
    /// The side chats' pictures and the round that takes them (side_pictures.rs).
    pub(crate) pictures: crate::side_pictures::Pictures,
    /// Since when no side chat is in sight, and when the window last asked to look again.
    hidden: Option<Instant>,
    due: Option<Instant>,
    /// What its composer's page was told: the chat, its column (w, h), the zoom; numbered.
    told: Option<(String, i32, i32, i32)>,
    job: Option<(crate::remote_tab::jobs::SideBinding, bool, Option<u64>)>,
    job_generation: u64,
    /// Set on entry to a full-view child, consumed on return to the parent (also across Panoramica).
    pub(crate) return_focus: bool,
    generation: u64,
    /// The generation from which the chat told has been so: a band older is another's.
    since: u64,
    pub(crate) band: Option<(u64, Band)>,
    pub(crate) page: (f32, f32),
    /// What the last frame showed of the side chat in sight, for the checks (`picture` in
    /// script.rs, with CADREGA_SHELL_CHECK=1): its own timeline, or its picture standing in.
    pub(crate) shown: Option<String>,
}

impl Side {
    pub(crate) fn live_footer(&self) -> Option<crate::front::Front> {
        if self.hidden.is_some() { return None; }
        crate::front::Front::here(&self.told.as_ref()?.0)
    }

    pub(crate) fn retell_footer(&mut self) { self.told = None; }

    /// The composer's page is a new one: it is told its layout anew.
    pub fn forget_told(&mut self) {
        self.watch = Default::default();
        self.told = None;
        self.job = None;
        self.band = None;
    }

    pub(crate) fn job_band_number(&self, binding: &crate::remote_tab::jobs::SideBinding) -> Option<u64> {
        self.job.as_ref().filter(|(j, keyboard, _)| j == binding && *keyboard).map(|_| self.job_generation)
    }
}

/// The conversation a tab shows as a side chat natively: a `chat` tab, where the native column
/// is on (`column`).
pub(crate) fn side_chat(column: bool, tab: &cadrega_core_client::WorkspaceTab) -> Option<String> {
    if !column || tab.kind != cadrega_core_client::TabKind::Chat {
        return None;
    }
    tab.chat.as_ref().map(|c| c.conversation_id.clone())
}

impl Shell {
    /// The conversation a tab shows as a side chat natively: a `chat` tab, with the native column.
    pub(crate) fn side_chat_of(&self, tab: &cadrega_core_client::WorkspaceTab) -> Option<String> {
        side_chat(self.column.on, tab)
    }

    /// Orchestra already names the chat in its tab. Use this same inset for live
    /// content, early composer input and every size of its Panoramica picture.
    pub(crate) fn side_header_height(&self, id: &str) -> f32 {
        let Some(chat) = self.model.as_ref().and_then(|m| m.state.conversation(id)) else { return SIDE_HEADER };
        if chat.orchestra.is_some() { return 0.; }
        // This Mac can also be the executor of a paired chat's Orchestra job.
        if let Some(origin) = &chat.job_origin && let Some(owner) = self.current.chat()
            && origin.asker.matches(owner, None) && self.computers.jobs.planned(owner, origin.delegation_id.as_str())
        {
            return 0.;
        }
        SIDE_HEADER
    }

    /// A side chat's tab in front in `owner`'s panel this frame: shown if `owner` is the chat in
    /// front and the side chat is another (a pinned side chat with its own chat in front shows
    /// nothing: one chat, one composer).
    pub(crate) fn place_side(&mut self, owner: &str, chat: String, body: Rect, dx: f32, opacity: f32) {
        if self.current.local() != Some(owner) || self.current.local() == Some(chat.as_str()) || self.side.place.is_some() {
            return;
        }
        self.side.place = Some(SidePlace { chat, body: Rect { x: body.x + dx, ..body }, opacity });
    }

    /// A local job uses the local side timeline and composer, even if its id equals the
    /// remote asker's. Only a binding from both Computers may place this surface.
    pub(crate) fn place_local_job(&mut self, binding: &crate::remote_tab::jobs::SideBinding, body: Rect, dx: f32, opacity: f32) {
        let Some(id) = binding.target.here_id() else { return };
        if !self.current.is(&binding.owner) || !matches!(binding.relation, crate::remote_tab::Kind::Job(_))
            || self.side.place.is_some() || self.pano_showing() || self.modal() { return; }
        self.side.place = Some(SidePlace { chat: id.into(), body: Rect { x: body.x + dx, ..body }, opacity });
    }

    /// A chat this chat's agent started, pressed (its row, its mark in the wait line, its
    /// «Messaggio da»): at the right as a side chat, its tab reused if this panel has one, the
    /// chat in front staying; with ⌘, in front.
    /// Of this Mac's timeline only: a paired Computer's has its own handler (paired.rs).
    pub(crate) fn open_started(&mut self, chat: &str, front: bool, cx: &mut Context<Self>) {
        let Some(target) = crate::front::Front::here(chat) else { return };
        let here = self.current.here_chat().map(str::to_string);
        let Some(here) = here.filter(|here| !(front || !self.column.on || self.is_bot(&self.current) || here == chat)) else {
            // Pressed into the front: the person's road (sidebar/later.rs `Taking`).
            self.later_brought(&target);
            self.go_to(target, 1., 0., cx);
            return;
        };
        let title = self.model.as_ref().and_then(|m| m.state.conversation(chat)).map(|c| c.title.clone()).filter(|t| !t.trim().is_empty()).unwrap_or_else(|| cadrega_i18n::t("shell.composer.startedChat").into());
        // A chat that is not under the chat in front (a fork's memory of a chat that stayed
        // with the original) opens where it lives: its starter in front, it at its side.
        let starter = self.model.as_ref().and_then(|m| m.state.conversation(chat)).and_then(|c| c.orchestra.as_ref()).map(|l| l.parent.clone());
        let owner = match starter {
            Some(starter) if !self.is_under(chat, &here) => {
                if let Some(front) = crate::front::Front::here(&starter) {
                    self.go_to(front, 1., 0., cx);
                }
                starter
            }
            _ => here,
        };
        let op = serde_json::json!({ "type": "chat.open", "owner": owner, "conversationId": chat, "title": title, "id": crate::header::new_id() });
        self.apply(vec![op], cx);
    }

    /// Whether a chat is one the chat `starter` started, at any depth.
    fn is_under(&self, chat: &str, starter: &str) -> bool {
        let Some(model) = self.model.as_ref() else { return true };
        let mut at = chat.to_string();
        // A link that loops ends the walk: a tree is never deeper than its few levels.
        for _ in 0..16 {
            match model.state.conversation(&at).and_then(|c| c.orchestra.as_ref()).map(|l| l.parent.clone()) {
                Some(parent) if parent == starter => return true,
                Some(parent) => at = parent,
                None => return false,
            }
        }
        false
    }

    /// The side chat's composer page said where its footer is, for a generation.
    pub(crate) fn side_footer(&mut self, generation: u64, bands: Vec<Band>, cx: &mut Context<Self>) {
        if generation < self.side.since {
            return;
        }
        let chat = self.side.told.as_ref().map(|t| t.0.clone());
        for band in bands {
            if Some(&band.conversation) != chat.as_ref() || !crate::drag_freeze::accepts(self.side.since, self.side.band.as_ref().map(|(g, _)| *g), generation) {
                continue;
            }
            self.side.band = Some((generation, band));
        }
        cx.notify();
    }

    /// What is out of sight rests. A timeline neither in sight (`live`) nor followed in the
    /// Panoramica sleeps at once (its stream reads no chat, what it hears asks for no frame)
    /// and goes `TIMELINE_KEPT` later; the camera goes as long after its last picture; with
    /// no side chat in sight the composer's page closes `PAGE_KEPT` later. One timer for the
    /// next of them, no polling.
    fn side_upkeep(&mut self, live: Option<&str>, followed: &[String], cx: &mut Context<Self>) {
        let now = Instant::now();
        for lens in &mut self.side.lenses {
            if live == Some(lens.chat.as_str()) || followed.iter().any(|c| *c == lens.chat) {
                lens.asleep = None;
            } else if lens.asleep.is_none() {
                lens.asleep = Some(now);
                lens.entity.update(cx, |t, _| {
                    t.set_quiet(false);
                    t.sleep();
                });
            }
        }
        self.side.lenses.retain(|l| l.asleep.is_none_or(|since| now.duration_since(since) < TIMELINE_KEPT));
        if self.side.pictures.shooting() || self.side.camera.is_none() {
            self.side.camera_idle = None;
        } else if now.duration_since(*self.side.camera_idle.get_or_insert(now)) >= TIMELINE_KEPT {
            self.side.camera = None;
            self.side.camera_idle = None;
        }
        let mut due: Vec<Instant> = self.side.lenses.iter().filter_map(|l| l.asleep).chain(self.side.camera_idle).map(|since| since + TIMELINE_KEPT).collect();
        if live.is_some() {
            self.side.hidden = None;
        } else {
            self.surfaces.context(&self.helper, SIDE_COMPOSER, serde_json::json!({ "visible": false }));
            let since = *self.side.hidden.get_or_insert(now);
            if now.duration_since(since) >= PAGE_KEPT && self.surfaces.has(SIDE_COMPOSER) {
                self.surfaces.close(&self.helper, SIDE_COMPOSER);
                self.side.forget_told();
                // Its keys go where keyboard.rs says now.
                self.settle_keyboard();
            }
            if self.surfaces.has(SIDE_COMPOSER) {
                due.push(since + PAGE_KEPT);
            }
        }
        // Looked at again when the next of them is due, once.
        if let Some(at) = due.into_iter().filter(|at| *at > now).min()
            && self.side.due != Some(at)
        {
            self.side.due = Some(at);
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(at.saturating_duration_since(Instant::now()) + Duration::from_millis(20)).await;
                let _ = this.update(cx, |_, cx| cx.notify());
            })
            .detach();
        }
    }

    /// A side chat's own timeline: the one it has, else a new one with its own connection to
    /// the core (the core sends a chat's records only to a connection that reads it). What the
    /// main timeline knows of the chats is given to it, not read again.
    pub(crate) fn side_lens(&mut self, chat: &str, window: &mut Window, cx: &mut Context<Self>) -> Option<Entity<NativeTimeline>> {
        let now = Instant::now();
        if let Some(lens) = self.side.lenses.iter_mut().find(|l| l.chat == chat) {
            lens.used = now;
            return Some(lens.entity.clone());
        }
        let entity = self.side_new_timeline(cx)?;
        // What it asks of the window is the side chat in sight's to ask; a followed one asks nothing.
        cx.subscribe_in(&entity, window, |shell: &mut Shell, from, event: &Event, window, cx| {
            if shell.side.timeline().as_ref() == Some(from) {
                shell.side_event(event, window, cx);
            }
        })
        .detach();
        cx.observe(&entity, |shell, entity, cx| {
            if let Some(lens) = shell.side.lenses.iter_mut().find(|l| l.entity == entity) {
                lens.stale = true;
            }
            cx.notify();
        })
        .detach();
        // Past their room, the asleep one asked for longest ago goes.
        if self.side.lenses.len() > self.side_quality().live
            && let Some(i) = self.side.lenses.iter().enumerate().filter(|(_, l)| l.asleep.is_some()).min_by_key(|(_, l)| l.used).map(|(i, _)| i)
        {
            self.side.lenses.remove(i);
        }
        self.side.lenses.push(Lens { chat: chat.to_string(), entity: entity.clone(), used: now, pictured: None, stale: true, asleep: None });
        self.side_pictures_start(window, cx);
        Some(entity)
    }

    /// The camera: the timeline that lays chats out for their pictures alone, asleep (it
    /// follows no chat), made when the first picture is asked.
    pub(crate) fn side_camera(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<Entity<NativeTimeline>> {
        if let Some(camera) = self.side.camera.clone() {
            return Some(camera);
        }
        let camera = self.side_new_timeline(cx)?;
        camera.update(cx, |t, _| t.sleep());
        cx.observe(&camera, |_, _, cx| cx.notify()).detach();
        self.side.camera = Some(camera.clone());
        self.side_pictures_start(window, cx);
        Some(camera)
    }

    /// The core is at another address: the side chats' timelines read the old one. They go,
    /// and are made again as they are asked for.
    pub(crate) fn side_forget(&mut self) {
        self.side.lenses.clear();
        self.side.camera = None;
        self.side.camera_idle = None;
        self.side.pictures.forget_shot();
    }

    fn side_new_timeline(&mut self, cx: &mut Context<Self>) -> Option<Entity<NativeTimeline>> {
        let (url, token) = self.core.clone()?;
        let shared = self.native.as_ref().map(|main| main.read(cx).shared());
        Some(cx.new(|cx| {
            let mut timeline = NativeTimeline::new(cx);
            timeline.connect_as(&url, &token, shared, cx);
            timeline
        }))
    }

    /// The side chats this frame: the one in sight live (its ground under the pages, its header
    /// and timeline over the pages' input, its composer's page at its bottom), those the
    /// Panoramica shows by their pictures, those at work among them followed and pictured as
    /// they write, and the picture the camera is taking (side_pictures.rs).
    pub(crate) fn side_frame(&mut self, view: id, timelines: &mut Vec<(Option<crate::front::Front>, AnyElement)>, window: &mut Window, cx: &mut Context<Self>) -> (Vec<AnyElement>, Vec<AnyElement>) {
        let now = Instant::now();
        // Where the side chat's timeline shows this frame, for its search (find.rs): `side_live` says.
        self.find.clear_place(crate::find::Pane::Side);
        let windows = std::mem::take(&mut self.side.pictures.windows);
        let covered = self.covered();
        let place = self.side.place.take().filter(|p| !covered && p.body.w > 1. && p.body.h > self.side_header_height(&p.chat) + 1.);
        let live = place.as_ref().map(|p| p.chat.clone());
        // Under Settings nothing of it shows: no picture is asked for meanwhile.
        let tabs = if covered { Vec::new() } else { self.side_tabs() };
        let followed = self.side_followed(&windows, &tabs, cx);
        let names: Vec<String> = followed.iter().map(|t| t.chat.clone()).collect();
        if !covered {
            self.side_round(&tabs, live.as_deref(), &names, window, cx);
        }
        let (mut ground, mut over) = (Vec::new(), Vec::new());
        self.side.shown = None;
        // The side chats out of sight have no pages: the window's owner of them closes theirs
        // with any timeline it is not shown (`side_live` names the one in sight; their stills
        // are what shows of them in the Panoramica, in its pictures).
        match place {
            Some(p) => self.side_live(view, p, &mut ground, &mut over, window, cx),
            None => self.side.pictures.live = None,
        }
        over.extend(self.side_follow(&followed, window, cx));
        self.side_upkeep(live.as_deref(), &names, cx);
        // The camera lays out the chat it pictures, nothing in front of it (it reads the
        // images that chat's blocks asked for, and lets go of what it no longer pictures).
        if self.side.pictures.shooting()
            && let Some(camera) = self.side.camera.clone()
        {
            self.side_prepare(&camera, "new", false, &[], &[], window, cx);
        }
        over.extend(self.side_shoot(window, cx));
        // A miniature is part of the panel that placed it. In a crossing its header,
        // text and composer must all be below the next panel's grounds (shell/layers.rs).
        for w in windows.iter().filter(|w| w.opacity > 0.) {
            timelines.extend(self.side_window(w, now, window, cx).into_iter().map(|el| (Some(w.owner.clone()), el)));
        }
        (ground, over)
    }

    /// The side chat in sight, live: read and laid out as the chat in front of its timeline,
    /// its composer's page placed, and pictured once still (or at once, for a Panoramica that
    /// waits for it), as the chat in front is.
    fn side_live(&mut self, view: id, p: SidePlace, ground: &mut Vec<AnyElement>, over: &mut Vec<AnyElement>, window: &mut Window, cx: &mut Context<Self>) {
        let now = Instant::now();
        let Some(entity) = self.side_lens(&p.chat, window, cx) else { return };
        // Its pages an agent showed have places among the window's (shell/timeline.rs
        // `place_pages`), placed once its timeline is drawn.
        self.island_hosts.push((entity.clone(), false));
        if self.side.chat != p.chat {
            self.side.chat = p.chat.clone();
        }
        entity.update(cx, |t, _| {
            t.set_quiet(false);
            t.wake();
        });
        let body = p.body;
        let header = self.side_header_height(&p.chat);
        let column = Rect { y: body.y + header, h: body.h - header, ..body };
        // Its composer: a page of its own, one chat in it, at the column's size.
        let zoom = window.zoom();
        let native = crate::front::Front::here(&p.chat).filter(|front| self.native_footer(front));
        if native.is_some() && self.surfaces.has(SIDE_COMPOSER) {
            self.surfaces.close(&self.helper, SIDE_COMPOSER);
            self.side.forget_told();
        }
        let footer_view = native.as_ref().map(|front|
            self.native_footer_element(front, crate::composer::Placement::Side, column, None, p.opacity, window, cx));
        let height = footer_view.as_ref().map(|(height, _)| *height);
        if native.is_none() { self.side_page(&p.chat, column, zoom, !view.is_null()); }
        let band = self.side.band.as_ref().filter(|(g, b)| native.is_none() && *g >= self.side.since && b.conversation == p.chat).map(|(_, b)| b.clone());
        // Until its page has said its footer (it was closed while out of sight, or is another
        // chat's), the footer a side composer last had: the timeline keeps its height while the
        // page comes back, rather than filling the column and shrinking when it does.
        let last = self.side.pictures.metrics.map_or((0., 0., 0., 0.), |(footer, narrow, shift)| (footer.min(column.h), 0., shift, narrow));
        let fit = band.as_ref().map(|b| crate::drag_freeze::composer_fit(b.area[0], b.area[2], column.w, self.side.page.0));
        let (footer, top, shift, narrow) = band.as_ref().zip(fit).map_or(last, |(b, f)|
            ((b.footer * f.scale).min(column.h), b.top * f.scale, b.shift, b.narrow));
        let footer = height.unwrap_or(footer);
        let timeline = Rect { y: column.y + top, h: (column.h - top - footer).max(0.), ..column };
        if let Some((b, fit)) = band.as_ref().zip(fit).filter(|_| !view.is_null()) {
            self.place_side_composer(view, b, column, p.opacity, fit);
            // What the other side chats are laid out with for their pictures.
            self.side.pictures.footer_said(b.footer.min(column.h), b.narrow, b.shift, zoom);
        } else if let Some(h) = height {
            // What the other side chats are laid out with for their pictures.
            self.side.pictures.footer_said(h.min(column.h), 0., 0., zoom);
        }
        let chat = self.model.as_ref().and_then(|m| m.state.conversation(&p.chat)).cloned();
        let trect = TRect { x: timeline.x, y: timeline.y, w: timeline.w, h: timeline.h };
        let places = [(p.chat.clone(), trect, (column.x + shift, column.w, narrow))];
        // Its rows go on under its composer while its page shows it there, as the chat in
        // front's do (column.rs `footer_under`).
        let footers: Vec<(String, f32)> = ((height.is_some() || band.is_some()) && !view.is_null()).then(|| (p.chat.clone(), footer)).into_iter().collect();
        if self.side_prepare(&entity, &p.chat, true, &places, &footers, window, cx) {
            window.request_animation_frame();
        }
        if let Some(lens) = self.side.lenses.iter_mut().find(|l| l.chat == p.chat) {
            lens.stale = false;
        }
        ground.push(self.side_ground(body, p.opacity));
        if header > 0. { over.push(self.side_header(&p.chat, chat.as_ref(), body, p.opacity, cx)); }
        if timeline.h <= 0. {
            over.extend(footer_view.map(|(_, element)| element));
            self.side.pictures.live = None;
            return;
        }
        self.side.top_fade = crate::poses::TopFade::below_strip(timeline).map(|fade| (fade, p.opacity));
        let book = self.side.pictures.book.clone();
        let size = (trect.w, trect.h);
        self.side.pictures.live = Some((p.chat.clone(), size));
        // Its own search's pill stands at its timeline's top right, under its header (find.rs).
        self.find.place(crate::find::Pane::Side, entity.clone(), &p.chat, timeline, p.opacity);
        // A chat just brought in front here has nothing to draw until its page is read: its
        // picture stands in its place meanwhile, where it has one of this size.
        let stand_in = if entity.read(cx).can_draw(&p.chat) { None } else { self.side_picture_element(&p.chat, timeline, p.opacity, now) };
        if crate::switches::shell_check().is_some() {
            self.side.shown = Some(format!("side {}: {} {:.0}x{:.0}", p.chat, if stand_in.is_some() { "picture" } else { "live" }, timeline.w, timeline.h));
        }
        match stand_in {
            Some(picture) => over.push(picture),
            None => over.push(NativeTimeline::element(&entity, &p.chat, trect, p.opacity, book.clone().map(|book| crate::timeline::native::Watch { book, key: p.chat.clone() }), cx)),
        }
        over.extend(footer_view.map(|(_, element)| element));
        // Its pages an agent showed, live as the chat in front's are (islands).
        if let Some(host) = self.island_hosts.iter_mut().find(|h| h.0 == entity) {
            host.1 = true;
        }
        // Pictured from the screen: once still a moment and drawing what its picture does not
        // show; at once while the Panoramica waits for it where it is.
        let (Some(book), Some(chat)) = (book, chat.as_ref()) else { return };
        if (height.is_none() && band.is_none()) || !entity.read(cx).settled(&p.chat) {
            return;
        }
        // Its picture shows what it draws: it stands for the chat as it is listed now, so the
        // round does not picture it again the moment another tab comes in front.
        let look = self.side_look();
        if book.borrow().current(&p.chat, size) {
            self.side.pictures.noted(&p.chat, chat, look, now);
        }
        let holding = self.pano_holding(now);
        let at_rest = !self.pano_showing() && self.moveset_rests() && p.opacity >= 1.;
        let take = if holding {
            (!book.borrow().ready(&p.chat, size, now) && !book.borrow().asking(&p.chat, now)).then_some(Take { force: true })
        } else {
            (at_rest && book.borrow().due(&p.chat, size, now)).then_some(Take { force: false })
        };
        if let Some(take) = take {
            over.push(NativeTimeline::picture_element(&entity, &p.chat, trect, crate::timeline::native::Watch { book, key: p.chat.clone() }, take, true));
            self.side.pictures.noted(&p.chat, chat, look, now);
        }
        if holding {
            self.pano_release(now);
        }
    }

    /// The side chat in front's composer in its window of the Panoramica, at the window's
    /// scale and fading: it is not shown there, and goes and comes back with the window.
    pub(crate) fn place_side_composer_scaled(&mut self, view: id, chat: &str, r: Rect, k: f32, opacity: f32) {
        if view.is_null() || opacity <= 0.01 || !self.surfaces.has(SIDE_COMPOSER) {
            return;
        }
        let Some(b) = self.side.band.as_ref().filter(|(g, b)| *g >= self.side.since && b.conversation == chat).map(|(_, b)| b.clone()) else { return };
        let [bx, by, _, bh] = b.area;
        let bw = (r.w / k.max(1e-4)).min(self.side.page.0);
        let h = (b.footer + b.bleed).min(bh);
        let window = [bx, by + bh - h, bw, h];
        let at = (r.x, r.y + r.h - h * k);
        let place = Place { size: self.side.page, at, scale: k, opacity, radius: 0., top: false, z: 0., cut: 0., hole: None, window: Some(window) };
        self.surfaces.place(view, &self.helper, SIDE_COMPOSER, place);
        // A picture there: the window takes the click.
        self.surfaces.set_takes(SIDE_COMPOSER, Some(Vec::new()));
    }

    /// A key can arrive before the first frame places the side footer. Open its generation and
    /// name its chat before dispatch; the helper orders these contexts before that first key.
    pub(crate) fn prepare_side_input(&mut self, parent: &crate::front::Front, chat: &str) {
        if crate::front::Front::here(chat).is_some_and(|f|self.native_footer(&f)) { return; }
        if !self.side.told.as_ref().is_some_and(|t| t.0 == chat) {
            let regions = self.frame_for(parent).0.regions();
            let body = regions.body.unwrap_or(regions.workspace);
            let column = Rect { h: (body.h - self.side_header_height(chat)).max(1.), ..body };
            self.surfaces.open(&self.helper, SIDE_COMPOSER, SurfaceQuery::Composer, (column.w.max(1.), column.h * 2.));
            if self.surfaces.has(SIDE_COMPOSER) {
                self.side_tell(chat, column, self.surfaces.zoom());
            }
        }
        if !self.side.return_focus {
            self.surfaces.context(&self.helper, crate::column::COMPOSER, serde_json::json!({ "focusComposer": null }));
            self.side.return_focus = true;
        }
        self.surfaces.context(&self.helper, SIDE_COMPOSER, serde_json::json!({ "focusComposer": chat }));
    }

    /// The side chat's composer page at its column's size, and told its layout (`side_tell`); with
    /// `live` false (no window to place it in) its size is only noted. While a divider is held
    /// the page keeps the size and layout of the press. On release the layout
    /// changes once and the surface can shrink when the new band arrives.
    pub(crate) fn side_page(&mut self, chat: &str, column: Rect, zoom: f32, live: bool) {
        let page = (column.w.max(1.), (column.h * 2.).max(1.));
        if self.side_held(chat, column, zoom) {
            if live {
                self.surfaces.open(&self.helper, SIDE_COMPOSER, SurfaceQuery::Composer, self.side.page);
            }
            return;
        }
        // A release can precede the new report. Resizing here below the old
        // band's width would send a second, conflicting size at placement.
        let width = self.side.band.as_ref()
            .filter(|(g, b)| *g >= self.side.since && b.conversation == chat)
            .map_or(page.0, |(_, b)| page.0.max(b.area[0] + b.area[2]));
        self.side.page = (width, page.1);
        if live {
            self.surfaces.open(&self.helper, SIDE_COMPOSER, SurfaceQuery::Composer, self.side.page);
            if !self.surfaces.has(SIDE_COMPOSER) { return; }
            self.surfaces.resize(&self.helper, SIDE_COMPOSER, self.side.page);
            self.side_tell(chat, column, zoom);
        }
    }

    /// Whether the side chat's page waits for a held divider's release: told this chat at this
    /// zoom, its job unchanged, its column's size alone different, and still in the slot noted.
    fn side_held(&mut self, chat: &str, column: Rect, zoom: f32) -> bool {
        let Some((told, w, h, z)) = self.side.told.clone() else { return false };
        let size = (column.w.round().max(1.) as i32, column.h.round().max(1.) as i32);
        if told != chat || z != (zoom * 1000.).round() as i32 || (w, h) == size || !self.drag_freeze.armed() {
            return false;
        }
        let job = self.exposed_job().filter(|j| j.target.here_id() == Some(chat)).map(|j| {
            let keyboard = self.job_keyboard(&j) == Some(&j.target);
            (j, keyboard, self.surfaces.generation(SIDE_COMPOSER))
        });
        if self.side.job != job {
            return false;
        }
        let Some((_, slot)) = self.side_slot() else { return false };
        self.drag_freeze.hold(SIDE_COMPOSER, &slot)
    }

    /// The side chat's page's layout as last told (drag_freeze.rs).
    pub(crate) fn side_slot(&self) -> Option<(String, crate::drag_freeze::Slot)> {
        let told = self.side.told.as_ref()?;
        Some((SIDE_COMPOSER.to_string(), crate::drag_freeze::Slot { owner: told.0.clone(), generation: self.side.generation, life: self.surfaces.generation(SIDE_COMPOSER) }))
    }

    /// What the side chat's composer page lays out, told when it changed.
    pub(crate) fn side_tell(&mut self, chat: &str, column: Rect, zoom: f32) {
        let context = serde_json::json!({ "visible": true, "directory": self.sidebar.directory, "imagine": false, "artifacts": false, "drafts": {} });
        self.surfaces.context(&self.helper, SIDE_COMPOSER, context);
        let (w, h) = (column.w.round().max(1.), column.h.round().max(1.));
        let told = (chat.to_string(), w as i32, h as i32, (zoom * 1000.).round() as i32);
        let job = self.exposed_job().filter(|j| j.target.here_id() == Some(chat)).map(|j| {
            let keyboard = self.job_keyboard(&j) == Some(&j.target);
            (j, keyboard, self.surfaces.generation(SIDE_COMPOSER))
        });
        let changed = self.side.job != job;
        if self.side.told.as_ref() == Some(&told) && !changed {
            return;
        }
        self.side.generation += 1;
        let generation = self.side.generation;
        if self.side.told.as_ref().is_none_or(|t| t.0 != chat) || self.side.job.as_ref().map(|j| &j.0) != job.as_ref().map(|j| &j.0) {
            self.side.since = generation;
            self.side.band = None;
            if self.surfaces.focused.as_deref() == Some(SIDE_COMPOSER) {
                self.surfaces.finish_composition(&self.helper, SIDE_COMPOSER);
                self.surfaces.text.reset();
            }
        }
        let mut composer = serde_json::json!({ "generation": generation, "front": chat, "chats": [{ "conversation": chat, "width": w, "height": h, "floating": false, "card": false }], "zoom": zoom });
        if let Some((_, keyboard, _)) = &job {
            if changed { self.side.job_generation = generation; }
            let destination = keyboard.then_some(chat);
            composer["chats"][0]["side"] = true.into();
            composer["keyboard"] = serde_json::json!(destination);
            composer["bandGeneration"] = self.side.job_generation.into();
            self.surfaces.publish_composer_bands(&self.helper, SIDE_COMPOSER, changed, destination, self.side.job_generation, serde_json::json!({ "composer": composer }));
        } else {
            self.helper.set_chat(SIDE_COMPOSER, chat);
            self.surfaces.context(&self.helper, SIDE_COMPOSER, serde_json::json!({ "composer": composer }));
        }
        self.side.job = job;
        self.side.told = Some(told);
        if let Some((surface, slot)) = self.side_slot() {
            self.drag_freeze.told(&surface, slot);
        }
    }

    pub(crate) fn sync_side_job(&mut self) {
        let Some((chat, w, h, zoom)) = self.side.told.clone() else { return };
        if self.exposed_job().is_some_and(|j| j.target.here_id() == Some(&chat)) {
            self.side_tell(&chat, Rect { x: 0., y: 0., w: w as f32, h: h as f32 }, zoom as f32 / 1000.);
        } else if self.side.job.is_some() {
            self.side.generation += 1;
            self.surfaces.publish_composer_bands(&self.helper, SIDE_COMPOSER, true, None, self.side.generation,
                serde_json::json!({"composer":{"generation":self.side.generation,"front":chat,"chats":[],"zoom":zoom as f32 / 1000.,"hidden":true,"keyboard":null,"bandGeneration":self.side.generation}}));
            self.side.forget_told();
        }
    }

    /// The side chat's footer at its column's bottom, as `place_column` places the chat in
    /// front's: the footer and its shadows at rest, its whole box while something floats over
    /// it; the pointer the page's where it lies over the timeline.
    fn place_side_composer(&mut self, view: id, b: &Band, column: Rect, opacity: f32, fit: crate::drag_freeze::ComposerFit) {
        let [_, by, _, bh] = b.area;
        let crate::drag_freeze::ComposerFit { x: bx, width: bw, offset: dx, page, scale } = fit;
        let whole = b.afloat || b.top > 0. || !b.over.is_empty();
        let mut window = if whole { [bx, by, bw, bh] } else {
            let h = (b.footer + b.bleed).min(bh);
            [bx, by + bh - h, bw, h]
        };
        let bottom = column.y + column.h;
        let mut y = bottom - window[3] * scale;
        if y < column.y {
            let over = (column.y - y) / scale;
            window[1] += over;
            window[3] = (window[3] - over).max(0.);
            y = column.y;
        }
        let at = (column.x + dx, y);
        let place = Place { size: (page, self.side.page.1), at, scale, opacity, radius: 0., top: false, z: 0., cut: 0., hole: None, window: Some(window) };
        self.surfaces.place(view, &self.helper, SIDE_COMPOSER, place);
        let takes = if b.open {
            vec![[bx, by, bw, bh]]
        } else {
            let mut takes = vec![[bx, by + bh - b.footer, bw, b.footer]];
            if b.top > 0. {
                takes.push([bx, by, bw, b.top]);
            }
            takes.extend(b.over.iter().copied());
            takes
        };
        let shown = Rect { x: at.0, y: at.1, w: window[2] * scale, h: window[3] * scale };
        let in_window = |[x, y, w, h]: [f32; 4]| intersect(Rect {
            x: at.0 + (x - window[0]) * scale, y: at.1 + (y - window[1]) * scale, w: w * scale, h: h * scale,
        }, shown);
        let over: Vec<Rect> = if b.open { vec![shown] } else { takes.iter().skip(1).copied().map(in_window).collect() };
        self.column.over_timeline.extend(over.into_iter().filter(|r| r.w > 0. && r.h > 0.));
        self.surfaces.set_takes(SIDE_COMPOSER, Some(takes));
        if let Some((job, _, _)) = &self.side.job {
            self.surfaces.mark_host_band(SIDE_COMPOSER, job.target.clone(), job.exposure);
        }
    }

    /// The side chat's ground: the column's, as `column_elements` paints it.
    fn side_ground(&self, body: Rect, opacity: f32) -> AnyElement {
        let theme = &self.theme;
        let mut layer = div().absolute().left(px(body.x)).top(px(body.y)).w(px(body.w)).h(px(body.h)).opacity(opacity);
        if theme.glass.translucent {
            layer = layer.bg(theme.glass.center.map_or(theme.main, |fill| theme.bg.opacity(fill)));
        }
        layer
            .child(match &theme.tab_bar {
                crate::kit::css::Paint::Solid(color) => div().absolute().size_full().bg(*color),
                crate::kit::css::Paint::Vertical(stops) => {
                    let (a, b) = (stops[0], *stops.last().unwrap());
                    div().absolute().size_full().bg(linear_gradient(180., linear_color_stop(a.0, a.1), linear_color_stop(b.0, b.1)))
                }
            })
            .into_any_element()
    }

    /// The side chat's own header: its provider's mark, its title, what it is doing in a word,
    /// and a control that brings it in front.
    fn side_header(&self, id: &str, chat: Option<&cadrega_core_client::Conversation>, body: Rect, opacity: f32, cx: &mut Context<Self>) -> AnyElement {
        let theme = &self.theme;
        let ink = theme.header.clone();
        let provider = chat.and_then(|c| serde_json::to_value(c.provider).ok()).and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        let title = chat.map(|c| c.title.clone()).filter(|t| !t.trim().is_empty()).unwrap_or_else(|| cadrega_i18n::t("shell.menu.chat").into());
        // What it is doing, still (no shimmer here: its timeline's wait line has that).
        let state = chat.and_then(state_word);
        let starter = chat.and_then(|c| c.orchestra.as_ref()).and_then(|o| self.model.as_ref().and_then(|m| m.state.conversation(&o.parent))).filter(|s| self.current.here_chat() != Some(s.id.as_str())).map(|s| s.title.clone());
        let front = id.to_string();
        // A glyph alone in a header: the grammar's circle, 1:1.
        let button = crate::kit::elements::circle("side-front", 28.)
            .relative()
            .text_color(ink.button)
            .hover(move |s| s.bg(ink.button_ground).text_color(ink.button_hover))
            .child(crate::sidebar::placed(&self.sidebar.placed, "side-front"))
            .child(icon("cxArrowUpRight").size(px(16.)))
            .on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, _, cx| {
                cx.stop_propagation();
                if let Some(front) = crate::front::Front::here(&front) {
                    shell.go_to(front, 1., 0., cx);
                }
            }));
        let button = tipped(button, "side-front", Tip::new(cadrega_i18n::t("shell.header.bringThisChatToFront")).keys(cadrega_i18n::t("shell.panel.click")), &self.sidebar.placed, cx);
        div()
            .id("side-header")
            .absolute()
            .left(px(body.x))
            .top(px(body.y))
            .w(px(body.w))
            .h(px(SIDE_HEADER))
            .opacity(opacity)
            .flex()
            .items_center()
            .gap(px(8.))
            .pl(px(16.))
            .pr(px(10.))
            .border_b_1()
            .border_color(theme.header.sep)
            .occlude()
            .text_color(theme.header.title)
            .typeset(kind(14., 20., 400., Tracking::Body), theme.font)
            .child(crate::sidebar::marks::mark(crate::sidebar::marks::of_started(Some(&provider)), theme.header.title, 16.))
            .child(div().min_w_0().flex_shrink().truncate().child(title))
            .when_some(chat.and_then(crate::header::origin_words), |d, words| d.child(div().min_w_0().truncate().text_color(theme.header.project).child(words)))
            .when_some(state, |d, s| d.child(div().flex_none().text_color(theme.header.project).child(s)))
            .when_some(starter, |d, s| d.child(div().min_w_0().flex_shrink().truncate().text_color(theme.header.project).child(cadrega_i18n::tf("shell.header.from", &[("s", &(s).to_string())]))))
            .child(div().flex_1())
            .child(button)
            .into_any_element()
    }

    /// What the side chat's timeline asks of the window: as the main timeline's, for its own
    /// chat. Its agents' rows bring it in front on its Subagenti tab (an agent's lane is its
    /// chat's, and the Subagenti tab reads the executions of the chat whose panel holds it);
    /// a chat it started opens beside, in another tab, or in front with ⌘.
    pub(crate) fn side_event(&mut self, event: &Event, window: &mut Window, cx: &mut Context<Self>) {
        if let Event::OpenChatReference(chip) = event {
            let Some(source) = crate::front::ChatKey::here(&self.side.chat) else { return };
            if let Some(job) = self.exposed_job() {
                if job.target != source { return; }
            } else {
                let panel = self.panel_of(&self.current);
                let Some(parent) = self.current.local() else { return };
                if !panel.open || !matches!(panel.full_chat(parent), crate::model::ChatPlace::Side { conversation, .. } if conversation == source.id()) { return; }
            }
            self.native_reference(&source, self.side.timeline(), chip, cx);
            return;
        }
        let side = self.side.chat.clone();
        match event {
            Event::OpenAgent { execution, name } => {
                let op = serde_json::json!({ "type": "agents.show", "owner": side, "executionId": execution, "name": name, "id": crate::header::new_id() });
                self.apply(vec![op], cx);
                if let Some(side) = crate::front::Front::here(&side) {
                    self.go_to(side, 1., 0., cx);
                }
            }
            // An artifact's tile: in the panel of the chat in front, which holds the side chat, or
            // the window's viewer.
            Event::OpenArtifact { artifact, .. } => {
                let Some(owner) = self.current.local().map(str::to_string) else { return };
                self.open_artifact(&owner, artifact, cx);
            }
            Event::OpenAgents => {
                let op = serde_json::json!({ "type": "agents.show", "owner": side, "executionId": null, "id": crate::header::new_id() });
                self.apply(vec![op], cx);
                if let Some(side) = crate::front::Front::here(&side) {
                    self.go_to(side, 1., 0., cx);
                }
            }
            // A turn's changes are compared in the chat's own panel (the Revisione tab reads the
            // chat in front): it comes in front with them.
            Event::OpenReview { run, path } => {
                let mut review = serde_json::json!({ "scope": "turn", "runId": run });
                if let Some(path) = path {
                    review["path"] = serde_json::json!(path);
                }
                let op = serde_json::json!({ "type": "review.open", "owner": side, "review": review, "id": crate::header::new_id() });
                self.apply(vec![op], cx);
                if let Some(side) = crate::front::Front::here(&side) {
                    self.go_to(side, 1., 0., cx);
                }
            }
            // A message is not edited in place here (its editor is an island of the main
            // timeline): it stays as it is.
            Event::EditOpened => {
                if let Some(entity) = self.side.timeline() {
                    entity.update(cx, |t, cx| {
                        t.edit_close(false);
                        cx.notify();
                    });
                }
            }
            // Its pages an agent showed are islands as the main one's (2026-11-17): the pointer
            // over one is its page's.
            Event::IslandPointer { .. } => self.native_event(event, window, cx),
            // No chapters' cards, no Panoramica from here.
            Event::Chapter { .. } | Event::EmptyClick => {}
            // A file, the image viewer, a fork, the view, a chat attached or started: as the main one's.
            _ => self.native_event(event, window, cx),
        }
        // Its timeline pressed: ⌘F is its own from now (find.rs), said after the main one's word.
        if matches!(event, Event::Focused) {
            self.find.touched(crate::find::Pane::Side);
        }
    }
}

/// What a side chat is doing, in a word for its header: at work, waiting for the chats it
/// started, waiting for a place; nothing at rest.
pub(crate) fn state_word(chat: &cadrega_core_client::Conversation) -> Option<&'static str> {
    use cadrega_sidebar::ChatState;
    // Its own question or permission waits for the person, in its footer below.
    if chat.state == cadrega_core_client::RunState::Approval {
        return Some(ChatState::Asks.label());
    }
    if chat.run_id.is_some() {
        return Some(ChatState::Running.label());
    }
    let link = chat.orchestra.as_ref()?;
    if link.held.is_some() {
        return Some(ChatState::Waiting.label());
    }
    if link.pending.is_some() {
        return Some(ChatState::Queued.label());
    }
    // A started chat that ended says how, in the Orchestra menu's words (design D's
    // vocabulary): a fork's stop apart from the person's.
    let report = link.report.as_ref()?;
    Some(match (report.status.as_str(), report.reason.as_deref()) {
        ("completed", _) => ChatState::Completed.label(),
        ("failed", _) => ChatState::Failed.label(),
        ("interrupted", Some("fork")) if report.unstarted => cadrega_i18n::t("shell.header.stoppedNeverStarted"),
        ("interrupted", Some("fork")) => cadrega_i18n::t("shell.header.stoppedInterruptedByFork"),
        ("interrupted", _) => ChatState::Interrupted.label(),
        _ => return None,
    })
}

impl Side {
    /// The timeline of the side chat live in sight: one out of sight keeps where it last drew,
    /// and is nobody's to scroll or to hear.
    pub(crate) fn timeline(&self) -> Option<Entity<NativeTimeline>> {
        let (chat, _) = self.pictures.live.as_ref()?;
        self.lenses.iter().find(|l| l.chat == *chat).map(|l| l.entity.clone())
    }
}
