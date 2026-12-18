//! A read-only image of the same native card, in the same layer as its chat.
//! The live card is a child NSWindow. It cannot be scaled into a thumbnail or
//! placed behind the incoming chat during a crossing. Images belong to the main
//! window, like the title and composer pictures, and never take input.
use super::{CardView, Shell, Target};
use crate::front::Front;
use crate::model::CHAT_TAB;
use crate::motion::Rect;
use crate::pano::Laid;
use crate::poses::{SUMMARY_BOTTOM, SUMMARY_INSET, SUMMARY_UNDER_HEADER, SummaryPlace};
use gpui::{AnyElement, AppContext, Bounds, Context, IntoElement, KeptPicture, ParentElement, Styled, Window, canvas, div, point, px, size};
use std::cell::Cell;
use std::rc::Rc;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Tile {
    pub x: f32,
    pub y: f32,
    width: f32,
    pub max_h: f32,
    pub scale: f32,
    pub opacity: f32,
}

impl Tile {
    /// Follow the actual interpolated rectangle, including a grid's row offset,
    /// its delayed arrival from behind a full tab and an interrupted glide.
    fn of(laid: &Laid, place: SummaryPlace) -> Option<Self> {
        let scale = laid.scale;
        if laid.id != CHAT_TAB || laid.closing || scale <= 0. { return None; }
        let r = laid.rect;
        let head = if laid.header.is_some() { crate::layout::HEADER } else { 0. };
        let width = place.w.min(laid.home.w.min(r.w / scale) - 2. * SUMMARY_INSET);
        let y = head + SUMMARY_UNDER_HEADER;
        let max_h = place.max_h.min(r.h / scale - y - SUMMARY_BOTTOM);
        (width > 0. && max_h > 0.).then_some(Self {
            x: r.x + r.w - (width + SUMMARY_INSET) * scale, y: r.y + y * scale,
            width, max_h, scale, opacity: laid.opacity,
        })
    }

    pub(crate) fn rect(self, height: f32) -> Rect {
        Rect { x: self.x, y: self.y, w: self.width * self.scale, h: height.min(self.max_h) * self.scale }
    }
}

struct Image {
    picture: KeptPicture,
    height: f32,
    bounds: (f32, f32),
}

impl Image {
    fn element(&self, tile: Tile) -> AnyElement {
        let pic = self.picture.clone();
        let k = tile.scale.min(tile.width * tile.scale / self.bounds.0);
        let h = self.height.min(tile.max_h);
        let part = Bounds { origin: point(0., 0.), size: size(pic.width as f32, pic.height as f32 * h / self.bounds.1) };
        let w = self.bounds.0 * k;
        div().absolute().left(px(tile.x + tile.width * tile.scale - w)).top(px(tile.y))
            .w(px(w)).h(px(h * k)).opacity(tile.opacity)
            .child(canvas(|_, _, _| (), move |bounds, _, window, _| {
                window.paint_kept_picture(bounds, part, Default::default(), &pic)
            }).size_full()).into_any_element()
    }
}

// One image per owner. Only the two chats of a crossing can draw at once.
// Keep two more for a quick reversal, releasing their GPU textures on eviction.
const LIMIT: usize = 4;
struct Entry {
    chat: String,
    serial: u64,
    image: Option<Image>,
    pending: bool,
    dirty: bool,
    bounds: (f32, f32),
    style: (u64, u64, bool, f32),
}

#[derive(Default)]
pub(super) struct Pictures {
    entries: Vec<Entry>,
    serial: u64,
}

impl Pictures {
    pub(super) fn invalidate(&mut self, chat: &str) {
        if let Some(e) = self.entries.iter_mut().find(|e| e.chat == chat) { e.dirty = true; }
    }

    fn image(&self, chat: &str) -> Option<&Image> {
        self.entries.iter().find(|e| e.chat == chat)?.image.as_ref()
    }
}

impl Shell {
    pub(crate) fn summary_tile(&self, owner: &Front, grid: &[Laid]) -> Option<Tile> {
        // Tucked away in a narrow column at home: no card over the chat's picture either.
        if !self.summary_shows(owner) {
            return None;
        }
        let chat = grid.iter().find(|item| item.id == CHAT_TAB)?;
        if chat.header.as_ref().is_some_and(|id| id != owner) { return None; }
        // Use the live card's width and height limit even if the cached picture predates a resize.
        let target = Target { front: owner.clone(), pose: crate::poses::Pose::of(&self.panel_of(owner)) };
        Tile::of(chat, self.summary_place_for(&target))
    }

    pub(crate) fn summary_tile_height(&self) -> f32 {
        self.current.here_chat().and_then(|chat| self.panel.summary.pictures.image(chat))
            .map_or(self.panel.summary.height.max(1.), |image| image.height)
    }

    pub(crate) fn summary_grid(&mut self, grid: &[Laid]) {
        self.panel.summary.grid = if self.current.paired().is_some() {
            self.summary_tile(&self.current, grid)
        } else { None };
    }

    /// The off-screen copy never asks the core for anything. A cold grid can
    /// start with the owner's local model and whatever facts it already has.
    fn summary_capture(&mut self, chat: &str, width: f32, max_h: f32, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        // A measured card only needs its own pixels, not the entire column.
        let measured = self.panel.summary.kept_height(chat, width);
        let bounds = (width, measured.unwrap_or(max_h).min(max_h).ceil());
        if width < 1. || bounds.1 < 1. { return None; }
        let style = (self.style_rev, cadrega_i18n::locale_gen(), self.theme.mode == crate::kit::Mode::Dark, window.scale_factor() * window.zoom());
        let cache = &mut self.panel.summary.pictures;
        let mut entry = match cache.entries.iter().position(|e| e.chat == chat) {
            Some(i) => cache.entries.remove(i),
            None => Entry { chat: chat.into(), serial: 0, image: None, pending: false, dirty: true, bounds, style },
        };
        let request = !entry.pending && (entry.dirty || entry.style != style
            || (entry.bounds.0 - width).abs() > 1. || (entry.bounds.1 - bounds.1).abs() > 1.);
        if request {
            cache.serial += 1;
            entry.serial = cache.serial;
            entry.dirty = false;
            entry.bounds = bounds;
            entry.style = style;
        }
        let serial = entry.serial;
        cache.entries.push(entry);
        if cache.entries.len() > LIMIT && let Some(old) = cache.entries.remove(0).image {
            window.release_kept_picture(old.picture);
        }
        if !request { return None; }

        let s = &self.panel.summary;
        let card = s.want.as_ref().filter(|w| w.card.chat == chat).map(|w| w.card.clone())
            .or_else(|| self.summary_card(chat))?;
        let measured = Rc::new(Cell::new(0.));
        let shell = cx.entity().downgrade();
        let view = cx.new(|cx| {
            let mut view = CardView::new(card, 0, width, self.theme.clone(), self.sidebar.marks, shell, window.window_handle())
                .with_view(s.view_of(chat));
            view.show_at(&s.tiles, 0.);
            view.for_picture(measured.clone(), s.native.as_ref().map(|n| n.view.read(cx)))
        });
        let (tx, rx) = futures::channel::oneshot::channel();
        if let Some(entry) = self.panel.summary.pictures.entries.last_mut() {
            entry.pending = true;
        }
        cx.spawn_in(window, async move |this, cx| {
            let picture = rx.await.ok().flatten();
            let _ = this.update_in(cx, |shell, window, cx| {
                let cache = &mut shell.panel.summary.pictures;
                let mut entry = cache.entries.iter_mut().find(|e| e.serial == serial);
                if let Some(e) = entry.as_deref_mut() { e.pending = false; }
                let Some(picture) = picture else { return };
                let height = measured.get().min(bounds.1);
                let Some(entry) = entry.filter(|_| height > 0.) else {
                    window.release_kept_picture(picture);
                    return;
                };
                if let Some(old) = entry.image.replace(Image { picture, height, bounds }) {
                    window.release_kept_picture(old.picture);
                }
                if entry.dirty || shell.pano_showing() || shell.switch.is_some() { cx.notify(); }
            });
        }).detach();
        Some(crate::header::pictures::capture(view.into_any_element(), bounds, tx))
    }

    /// Append to the tagged foreground, so the departing summary goes behind
    /// the arriving chat and a click always selects the underlying tile.
    pub(crate) fn summary_layers(&mut self, arriving: &[Laid], departing: Option<(&Front, &[Laid])>,
        layers: &mut Vec<(Option<Front>, AnyElement)>, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let mut captures = Vec::new();
        let current = self.current.clone();
        if self.pano_showing() {
            if self.pano_drawn() == Some(0.) { return captures; }
            for (owner, grid) in departing.into_iter().chain(std::iter::once((&current, arriving))) {
                let Some(chat) = owner.here_chat() else { continue };
                let Some(tile) = self.summary_tile(owner, grid) else { continue };
                captures.extend(self.summary_capture(chat, tile.width, tile.max_h, window, cx));
                if let Some(image) = self.panel.summary.pictures.image(chat) {
                    layers.push((Some(owner.clone()), image.element(tile)));
                }
            }
        } else {
            // The one live NSWindow now belongs to the arriving owner. The
            // other card must still travel with the outgoing column.
            if let Some(sw) = &self.switch && sw.from != current && let Some(chat) = sw.from.here_chat()
                && self.panel.summary.target.is_some() && self.activity_open(&sw.from)
                && let Some(image) = self.panel.summary.pictures.image(chat)
            {
                let (dx, opacity) = sw.placement(true);
                let pose = crate::poses::Pose::of(&self.panel_of(&sw.from));
                let p = self.summary_place_for(&Target { front: sw.from.clone(), pose });
                let tile = Tile { x: p.x + dx, y: p.y, width: p.w, max_h: p.max_h, scale: 1., opacity };
                layers.push((Some(sw.from.clone()), image.element(tile)));
            }
            // Warm the next transition only once a real card has settled.
            if self.switch.is_none() && !self.panel.summary.animating() && self.frame.chrome.is_none()
                && let Some(target) = self.panel.summary.target.clone()
                && let Some(chat) = target.front.here_chat()
                && self.panel.summary.shown.is_some()
            {
                let p = self.summary_place_for(&target);
                captures.extend(self.summary_capture(chat, p.w, p.max_h, window, cx));
            }
        }
        captures
    }
}
