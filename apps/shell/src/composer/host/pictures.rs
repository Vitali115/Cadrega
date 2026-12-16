//! Capture the actual editor subtree once at home size. Miniatures prefer the
//! kept Metal texture and never register their hidden editor as a pointer target.
use super::*;
use gpui::{Bounds, ContentMask, Corners, KeptPicture, canvas, point, size};
use std::hash::{Hash, Hasher};
use std::time::Instant;

/// Maximum number of passive side chat composer textures kept in GPU memory.
pub(super) const SIDE_PICTURES_KEPT: usize = 24;

#[derive(Default)]
pub(super) struct FooterPicture {
    pub(super) capture: Option<(f32, f32)>,
    look: Option<u64>,
    kept: Option<KeptPicture>,
    serial: u64,
    miniature: bool,
    failures: u8,
    pub(super) retry_at: Option<Instant>,
    pub(super) dirty: bool,
    /// The last keystroke that changed the draft shown (executor time): while the person types,
    /// the live composer is drawn as it is and its picture is taken once the typing pauses.
    pub(super) typed: Option<Instant>,
    /// A frame is asked for once the typing pauses, to take the picture then.
    quiet_pending: bool,
    /// Pictures taken (for the tests).
    pub(super) taken: u64,
    layout: Option<((f32, f32), Placement, (f32, f32), f32)>,
}

impl FooterPicture {
    pub(super) fn clear(&mut self, window: &mut Window) {
        self.serial += 1;
        self.capture = None;
        self.retry_at = None;
        self.look = None;
        if let Some(picture) = self.kept.take() {
            window.release_kept_picture(picture);
        }
    }
}

/// Cached GPU texture for an unmounted side chat composer rendered in Panoramica
/// via the single shared passive camera (zero SSE streams or RPCs).
pub(super) struct SideComposerPicture {
    stamp: u64,
    size: (f32, f32),
    kept: Option<KeptPicture>,
    kept_size: (f32, f32),
    serial: u64,
    pending: Option<u64>,
    pub(super) used: Instant,
    pub(super) closed: bool,
}

impl SideComposerPicture {
    pub(super) fn clear(&mut self, window: &mut Window) {
        self.serial += 1;
        self.pending = None;
        if let Some(picture) = self.kept.take() {
            window.release_kept_picture(picture);
        }
    }
}

type CaptureReply = futures::channel::oneshot::Sender<Option<KeptPicture>>;

fn capture_view(
    view: Entity<ComposerView>,
    shown: bool,
    tx: CaptureReply,
) -> impl Styled + IntoElement {
    canvas(
        move |bounds, window, cx| {
            let mut child = view.into_any_element();
            let mask = (!shown).then(|| ContentMask {
                bounds: Bounds::default(),
            });
            window.with_content_mask(mask, |window| {
                child.prepaint_as_root(
                    bounds.origin,
                    bounds.size.map(gpui::AvailableSpace::Definite),
                    window,
                    cx,
                );
            });
            child
        },
        move |bounds, mut child, window, cx| {
            let (_, mark) = window.paint_picture(bounds, shown, |window| child.paint(window, cx));
            window.take_picture(
                &mark,
                Box::new(move |picture| {
                    let _ = tx.send(picture);
                }),
            );
        },
    )
}

fn paint_picture_quad(
    shown: Rect,
    footer: Rect,
    opacity: f32,
    radius: Corners<gpui::Pixels>,
    pic: KeptPicture,
) -> AnyElement {
    let part = Bounds {
        origin: point(0., 0.),
        size: size(pic.width as f32, pic.height as f32),
    };
    div()
        .absolute()
        .left(px(shown.x))
        .top(px(shown.y))
        .w(px(shown.w))
        .h(px(shown.h))
        .opacity(opacity)
        .overflow_hidden()
        .child(
            canvas(
                |_, _, _| (),
                move |bounds, _, window, _| {
                    window.paint_kept_picture(bounds, part, radius, &pic)
                },
            )
            .absolute()
            .left(px(footer.x - shown.x))
            .top(px(footer.y - shown.y))
            .w(px(footer.w))
            .h(px(footer.h)),
        )
        .into_any_element()
}

impl Shell {
    pub(super) fn composer_picture_look(&self, window: &Window) -> u64 {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        cadrega_i18n::locale_gen().hash(&mut h);
        self.side_look().hash(&mut h);
        window.scale_factor().to_bits().hash(&mut h);
        window.zoom().to_bits().hash(&mut h);
        h.finish()
    }

    pub(super) fn composer_capture(
        &mut self,
        dest: ComposerTarget,
        id: gpui::EntityId,
        dims: (f32, f32),
        look: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> CaptureReply {
        let cache = &mut self.composer.mounted.get_mut(&dest).unwrap().picture;
        cache.capture = Some(dims);
        cache.look = Some(look);
        cache.dirty = false;
        cache.serial += 1;
        cache.taken += 1;
        let serial = cache.serial;
        let (tx, rx) = futures::channel::oneshot::channel();

        cx.spawn_in(window, async move |this, cx| {
            let result = rx.await.ok().flatten();
            let _ = this.update_in(cx, |shell, window, cx| {
                if let Some(slot) = shell.composer.mounted.get_mut(&dest)
                    && slot.view.entity_id() == id
                    && slot.picture.serial == serial
                {
                    if let Some(new) = result {
                        slot.picture.failures = 0;
                        slot.picture.retry_at = None;
                        if let Some(old) = slot.picture.kept.replace(new) {
                            window.release_kept_picture(old);
                        }
                        // Drawn as a miniature, the new picture is shown at the next frame. The live
                        // composer shows itself: its picture waits, kept, for the next miniature.
                        if slot.picture.miniature {
                            cx.notify();
                        }
                    } else {
                        let cache = &mut slot.picture;
                        cache.capture = None;
                        if cache.miniature {
                            // Even at rest the card needs another frame. A permanently unavailable
                            // GPU must never turn this into a redraw at the display refresh rate.
                            let delay = std::time::Duration::from_millis(80 << cache.failures.min(5));
                            cache.failures = cache.failures.saturating_add(1);
                            cache.retry_at = Some(cx.background_executor().now() + delay);
                            cx.spawn(async move |this, cx| {
                                cx.background_executor().timer(delay).await;
                                let _ = this.update(cx, |shell, cx| {
                                    if let Some(slot) = shell.composer.mounted.get_mut(&dest)
                                        && slot.view.entity_id() == id && slot.picture.serial == serial
                                        && slot.picture.miniature && (slot.visible || slot.pictured)
                                    {
                                        slot.picture.retry_at = None;
                                        cx.notify();
                                    }
                                });
                            }).detach();
                        }
                    }
                } else if let Some(old) = result {
                    window.release_kept_picture(old);
                }
            });
        })
        .detach();
        tx
    }

    fn side_camera_capture(
        &mut self,
        dest: ComposerTarget,
        stamp: u64,
        dims: (f32, f32),
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> CaptureReply {
        let now = Instant::now();
        let entry = self
            .composer
            .side_pictures
            .entry(dest.clone())
            .or_insert_with(|| SideComposerPicture {
                stamp: 0,
                size: dims,
                kept: None,
                kept_size: (0., 0.),
                serial: 0,
                pending: None,
                used: now,
                closed: false,
            });
        entry.size = dims;
        entry.used = now;
        entry.closed = false;
        entry.pending = Some(stamp);
        entry.serial += 1;
        let serial = entry.serial;
        let (tx, rx) = futures::channel::oneshot::channel();

        cx.spawn_in(window, async move |this, cx| {
            let result = rx.await.ok().flatten();
            let _ = this.update_in(cx, |shell, window, cx| {
                if let Some(entry) = shell.composer.side_pictures.get_mut(&dest)
                    && entry.serial == serial
                {
                    if let Some(new) = result {
                        entry.pending = None;
                        entry.stamp = stamp;
                        entry.kept_size = dims;
                        if let Some(old) = entry.kept.replace(new) {
                            window.release_kept_picture(old);
                        }
                        cx.notify();
                    } else {
                        // Keep this stamp pending during cooldown so another side chat
                        // can use the single camera, even if this one keeps failing.
                        cx.spawn(async move |this, cx| {
                            cx.background_executor().timer(std::time::Duration::from_secs(1)).await;
                            let _ = this.update(cx, |shell, cx| {
                                if let Some(entry) = shell.composer.side_pictures.get_mut(&dest)
                                    && entry.serial == serial
                                {
                                    entry.pending = None;
                                    if shell.pano_showing() { cx.notify(); }
                                }
                            });
                        }).detach();
                    }
                } else if let Some(old) = result {
                    window.release_kept_picture(old);
                }
            });
        })
        .detach();
        tx
    }

    pub(super) fn live_picture(
        &mut self,
        dest: ComposerTarget,
        view: Entity<ComposerView>,
        footer: Rect,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let dims = (footer.w, footer.h);
        let look = self.composer_picture_look(window);
        let cache = &mut self.composer.mounted.get_mut(&dest).unwrap().picture;
        cache.miniature = false;
        cache.retry_at = None;
        cache.layout = None;
        if cache.capture == Some(dims) && cache.look == Some(look) && !cache.dirty {
            return view.into_any_element();
        }
        if cache.capture != Some(dims) || cache.look != Some(look) {
            cache.clear(window);
        }
        // Typing: no picture at each keystroke. The live composer is drawn as it is, its picture
        // stays to be taken (`dirty`), at the frame after the typing pauses (asked for here) or
        // by the first miniature that needs it (`pictured_footer`).
        let now = cx.background_executor().now();
        if let Some(at) = cache.typed
            && now.saturating_duration_since(at) < super::SAVE_QUIET
        {
            cache.dirty = true;
            if !cache.quiet_pending {
                cache.quiet_pending = true;
                let wait = super::SAVE_QUIET - now.saturating_duration_since(at);
                self.picture_after_typing(dest, wait, cx);
            }
            return view.into_any_element();
        }
        let tx = self.composer_capture(dest, view.entity_id(), dims, look, window, cx);
        capture_view(view, true, tx)
            .w(px(footer.w))
            .h(px(footer.h))
            .into_any_element()
    }

    /// One frame once the typing in `dest` pauses, for its picture to be taken then: none while
    /// keystrokes keep coming, none when nothing is left to take.
    fn picture_after_typing(&mut self, dest: ComposerTarget, wait: std::time::Duration, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| {
            let mut wait = wait;
            loop {
                cx.background_executor().timer(wait).await;
                let again = this.update(cx, |s, cx| {
                    let now = cx.background_executor().now();
                    let slot = s.composer.mounted.get_mut(&dest)?;
                    let since = slot.picture.typed.map_or(super::SAVE_QUIET, |at| now.saturating_duration_since(at));
                    if since < super::SAVE_QUIET {
                        return Some(super::SAVE_QUIET - since);
                    }
                    slot.picture.quiet_pending = false;
                    slot.picture.typed = None;
                    if slot.picture.dirty && slot.visible {
                        cx.notify();
                    }
                    None
                });
                match again {
                    Ok(Some(next)) => wait = next,
                    _ => break,
                }
            }
        })
        .detach();
    }

    pub(super) fn pictured_footer(
        &mut self,
        front: &Front,
        placement: Placement,
        p: ColumnPlace,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> (f32, AnyElement) {
        let home = Rect {
            x: 0.,
            y: 0.,
            w: p.size.0,
            h: p.size.1,
        };
        let dest = target(front);
        let launcher = front.is_draft() && placement != Placement::Floating;
        let vp = window.viewport_size();
        let viewport = (f32::from(vp.width), f32::from(vp.height));
        let look = self.composer_picture_look(window);
        let generation = self.composer_generation(&dest);
        let slot = self.composer.mounted.get_mut(&dest);
        let (view, height) = if let Some(slot) = slot
            && slot.connection.as_ref().map(|b| b.generation) == generation
            && !slot.picture.dirty
            && slot.picture.look == Some(look)
            && let Some((size, place, window_size, height)) = slot.picture.layout
            && (size, place, window_size) == (p.size, placement, viewport)
        {
            slot.visible = true;
            (slot.view.clone(), height)
        } else {
            let (view, layout) = self.native_footer_layout(front, placement, home, window, cx);
            let height = layout.height.min(home.h);
            self.composer.mounted.get_mut(&dest).unwrap().picture.layout =
                Some((p.size, placement, viewport, height));
            (view, height)
        };
        if !matches!(placement, Placement::Floating | Placement::Side)
            && let Some(slot) = self.composer.mounted.get_mut(&dest)
        {
            slot.height = Some(height);
        }
        let dock = (placement == Placement::Main && !launcher).then(|| self.column.docks.get(front).copied()).flatten();
        let (dx, width) = super::docked_span(footer_span(placement, launcher, home.w, viewport.0), dock);
        let dy = if launcher {
            launcher_top(home.h, height, viewport)
        } else {
            home.h - height
        };
        let footer = Rect {
            x: p.at.0 + dx * p.scale,
            y: p.at.1 + dy * p.scale,
            w: width * p.scale,
            h: height * p.scale,
        };
        let shown = p
            .within
            .map_or(footer, |clip| crate::column::intersect(footer, clip));
        let dims = (width, height);
        let cache = &mut self.composer.mounted.get_mut(&dest).unwrap().picture;
        if cache.look != Some(look) || cache.capture.is_some_and(|size| size != dims) {
            cache.clear(window);
        }
        let picture = cache.kept.clone();
        let needs_capture = (cache.dirty || cache.capture.is_none())
            && cache.retry_at.is_none_or(|at| cx.background_executor().now() >= at);
        cache.miniature = true;
        if needs_capture && width > 0. && height > 0. {
            // Hoist the off-screen capture to the root render tree (outside `in_main`) so
            // sidebar content masks never clip the left edge of the captured Metal texture.
            let tx = self.composer_capture(dest.clone(), view.entity_id(), dims, look, window, cx);
            self.composer.captures.push(
                capture_view(view.clone(), false, tx)
                    .absolute()
                    .left_0()
                    .top_0()
                    .w(px(width))
                    .h(px(height))
                    .into_any_element(),
            );
        }
        let element = match picture {
            Some(pic) => {
                let radius = if p.card {
                    Corners {
                        top_left: px(0.),
                        top_right: px(0.),
                        bottom_right: px(p.radius),
                        bottom_left: px(p.radius),
                    }
                } else {
                    Corners::all(px(0.))
                };
                paint_picture_quad(shown, footer, p.opacity, radius, pic)
            }
            None => {
                // A fresh draft may never have had a live frame. Draw its measured card
                // and first line passively until the texture arrives. No editor hit target.
                let v = view.read(cx);
                let layout = v.layout();
                let text = &v.snapshot().draft.text;
                let label = if text.is_empty() { layout.map_or("", |l| l.placeholder.as_str()) } else { text };
                let card = layout.map_or(Rect { x: 0., y: 0., w: width, h: height }, |l| l.card);
                let k = p.scale;
                div().absolute().left(px(shown.x)).top(px(shown.y)).w(px(shown.w)).h(px(shown.h))
                    .opacity(p.opacity).overflow_hidden()
                    .child(div().absolute()
                        .left(px(footer.x - shown.x + card.x * k)).top(px(footer.y - shown.y + card.y * k))
                        .w(px(card.w * k)).h(px(card.h * k)).rounded(px(layout.map_or(12., |l| l.radius) * k))
                        .bg(self.theme.raised).border_1().border_color(self.theme.border)
                        .p(px(12. * k)).text_size(px(14. * k)).overflow_hidden()
                        .text_color(if text.is_empty() { self.theme.muted } else { self.theme.text })
                        .child(label.lines().next().unwrap_or_default().chars().take(128).collect::<String>()))
                    .into_any_element()
            },
        };
        (height, element)
    }

    fn side_composer_stamp(
        &self,
        dest: &ComposerTarget,
        conversation: Option<&cadrega_core_client::Conversation>,
        facts: &above::ChatFacts,
        column: (f32, f32),
        viewport: (f32, f32),
        look: u64,
    ) -> u64 {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        cadrega_i18n::locale_gen().hash(&mut h);
        look.hash(&mut h);
        column.0.to_bits().hash(&mut h);
        column.1.to_bits().hash(&mut h);
        viewport.0.to_bits().hash(&mut h);
        viewport.1.to_bits().hash(&mut h);
        self.composer.store.shared_revision(&dest.computer).hash(&mut h);
        self.composer.store.draft_revision(dest).hash(&mut h);
        self.composer.voice_rev.hash(&mut h);
        self.call_voice_host().hash(&mut h);
        if let Some(c) = conversation {
            c.provider.hash(&mut h);
            c.provider_instance_id.hash(&mut h);
            c.model.hash(&mut h);
            c.effort.hash(&mut h);
            c.fast.hash(&mut h);
            c.can_steer.hash(&mut h);
            c.can_interrupt_and_send.hash(&mut h);
            c.orchestra_paused.hash(&mut h);
            if let Some(held) = &c.orchestra_held {
                held.count.hash(&mut h);
                held.reason.hash(&mut h);
                held.retry_at.map(f64::to_bits).hash(&mut h);
            }
            c.running_provider.hash(&mut h);
            c.running_provider_instance_id.hash(&mut h);
            c.run_id.hash(&mut h);
            c.state.hash(&mut h);
            c.last_turn_id.hash(&mut h);
            c.resume.as_ref().map(|r| &r.turn_id).hash(&mut h);
            c.running_permission_mode.hash(&mut h);
            c.permissions.hash(&mut h);
        }
        facts.group.hash(&mut h);
        facts.running.hash(&mut h);
        facts.waiting.hash(&mut h);
        facts.cancelling.hash(&mut h);
        facts.chats_at_work.hash(&mut h);
        facts.voice.hash(&mut h);
        facts.importing.hash(&mut h);
        facts.cwd.hash(&mut h);
        if let Some(b) = &facts.bot {
            b.name.hash(&mut h);
            b.display.hash(&mut h);
            b.shape.hash(&mut h);
            b.color.hash(&mut h);
        }
        facts.asks.len().hash(&mut h);
        for ask in &facts.asks {
            ask.chat.hash(&mut h);
            ask.title.hash(&mut h);
            ask.provider.hash(&mut h);
            ask.permission.hash(&mut h);
        }
        if let Some(banner) = &facts.orchestra_banner {
            banner.paused.hash(&mut h);
            banner.held_count.hash(&mut h);
            banner.reason.hash(&mut h);
            banner.retry_at.map(f64::to_bits).hash(&mut h);
            banner.active_children.hash(&mut h);
            banner.last_turn_id.hash(&mut h);
            banner.running.hash(&mut h);
        }
        h.finish()
    }

    /// Real native composer picture for a side chat window in Panoramica.
    ///
    /// - If the side chat is already mounted (and not live elsewhere this frame), reuses its
    ///   kept GPU texture (re-capturing at top level only when dirty/resized) while keeping
    ///   `slot.visible = false` so background SSE streams stay closed in Panoramica.
    /// - Otherwise, renders a real passive snapshot via the single shared `composer.camera`
    ///   (at most one unmounted capture per frame, zero SSE streams, zero RPCs) and caches
    ///   the resulting Metal texture (LRU cap `SIDE_PICTURES_KEPT`).
    pub(crate) fn side_composer_picture(
        &mut self,
        w: &crate::side_pictures::SideWindow,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<(f32, Option<AnyElement>)> {
        if w.opacity <= 0. {
            return None;
        }
        let front = Front::here(&w.chat)?;
        if !self.native_footer(&front) {
            return None;
        }
        let column_w = w.body.w.max(0.);
        let column_h = (w.body.h - self.side_header_height(&w.chat)).max(0.);
        if column_w <= 0. || column_h <= 0. {
            return None;
        }
        let dest = target(&front);
        let vp = window.viewport_size();
        let viewport = (f32::from(vp.width), f32::from(vp.height));
        let (dx, width) = footer_span(Placement::Side, false, column_w, viewport.0);
        if width <= 0. {
            return None;
        }
        let look = self.composer_picture_look(window);
        let r = w.rect;
        let k = w.scale;
        let footer_rect = |height: f32| Rect {
            x: r.x + dx * k,
            y: r.y + r.h - height * k,
            w: width * k,
            h: height * k,
        };

        // Path A: already mounted and not simultaneously live in another column.
        if self.composer.mounted.get(&dest).is_some_and(|s| !s.visible) {
            let now = Instant::now();
            let fast = {
                let slot = self.composer.mounted.get_mut(&dest).unwrap();
                slot.pictured = true;
                slot.last_used = now;
                if !slot.picture.dirty
                    && slot.picture.look == Some(look)
                    && let Some((cw, ch)) = slot.picture.capture
                    && (cw - width).abs() < 0.5
                    && ch > 0.
                    && ch <= column_h + 0.5
                    && let Some(pic) = slot.picture.kept.clone()
                {
                    Some((ch.min(column_h), pic))
                } else {
                    None
                }
            };
            if let Some((height, pic)) = fast {
                if self.side.pictures.metrics.is_none() {
                    self.side.pictures.footer_said(height.min(column_h), 0., 0., window.zoom());
                }
                let rect = footer_rect(height);
                return Some((
                    height,
                    Some(paint_picture_quad(rect, rect, w.opacity, Corners::all(px(0.)), pic)),
                ));
            }

            // Re-measure and capture the mounted view at side dimensions without reconnecting streams.
            let revision = self.model.as_ref().map(|m| m.chats_rev());
            let facts = if revision != self.composer.mounted[&dest].facts_revision {
                self.composer.mounted.get_mut(&dest).unwrap().facts_revision = revision;
                let all = self.model.as_ref().map(|m| m.state.conversations.as_slice()).unwrap_or_default();
                Some(
                    self.conversation_row(&front)
                        .map(|row| above::ChatFacts::of(row, all, true))
                        .unwrap_or_default(),
                )
            } else {
                None
            };
            let prefs = self
                .model
                .as_ref()
                .and_then(|m| m.appearance.as_ref())
                .map(|a| a.providers.clone());
            let voice = self.composer.voice.clone();
            let voice_host = self.call_voice_host();
            let view = self.composer.mounted[&dest].view.clone();
            let (layout, visual_changed) = view.update(cx, |v, cx| {
                let mut changed = false;
                if let Some(facts) = facts {
                    changed |= v.chat != facts;
                    v.set_chat(facts, cx);
                }
                changed |= !v.voice || v.voice_host != voice_host || v.tray.is_some();
                v.voice = true;
                v.voice_host = voice_host;
                v.set_voice_facts(&voice, cx);
                v.tray = None;
                v.set_other_computer(None, cx);
                v.set_provider_prefs(prefs.as_ref(), cx);
                v.set_theme(self.theme.clone(), cx);
                v.set_frame(
                    FooterFrame {
                        width,
                        container_width: column_w,
                        column_height: column_h,
                    },
                    cx,
                );
                v.set_placement(Placement::Side, cx);
                (v.prepare_layout(window, cx), changed)
            });
            let height = layout.height.min(column_h);
            if self.side.pictures.metrics.is_none() && height > 0. {
                self.side.pictures.footer_said(height, 0., 0., window.zoom());
            }
            let dims = (width, height);
            let cache = &mut self.composer.mounted.get_mut(&dest).unwrap().picture;
            if visual_changed {
                cache.dirty = true;
            }
            if cache.look != Some(look) || cache.capture.is_some_and(|size| size != dims) {
                cache.clear(window);
            }
            let pic = cache.kept.clone();
            let needs_capture = (cache.dirty || cache.capture.is_none())
                && cache.retry_at.is_none_or(|at| cx.background_executor().now() >= at);
            cache.miniature = true;
            if needs_capture && width > 0. && height > 0. {
                let tx = self.composer_capture(dest, view.entity_id(), dims, look, window, cx);
                self.composer.captures.push(
                    capture_view(view, false, tx)
                        .absolute()
                        .left_0()
                        .top_0()
                        .w(px(width))
                        .h(px(height))
                        .into_any_element(),
                );
            }
            let rect = footer_rect(height);
            return Some((
                height,
                pic.map(|p| paint_picture_quad(rect, rect, w.opacity, Corners::all(px(0.)), p)),
            ));
        }

        // Path B: unmounted side chat — lightweight shared passive camera + LRU GPU cache.
        let all = self.model.as_ref().map(|m| m.state.conversations.as_slice()).unwrap_or_default();
        let conversation = self.conversation_row(&front).cloned();
        let facts = conversation
            .as_ref()
            .map(|row| above::ChatFacts::of(row, all, true))
            .unwrap_or_default();
        let stamp = self.side_composer_stamp(
            &dest,
            conversation.as_ref(),
            &facts,
            (column_w, column_h),
            viewport,
            look,
        );
        let now = Instant::now();
        if let Some(entry) = self.composer.side_pictures.get_mut(&dest) {
            entry.used = now;
            entry.closed = false;
            if entry.stamp == stamp
                && let Some(pic) = entry.kept.clone()
            {
                let height = entry.size.1.min(column_h);
                if self.side.pictures.metrics.is_none() && height > 0. {
                    self.side.pictures.footer_said(height, 0., 0., window.zoom());
                }
                let rect = footer_rect(height);
                return Some((
                    height,
                    Some(paint_picture_quad(rect, rect, w.opacity, Corners::all(px(0.)), pic)),
                ));
            }
        }

        let pending = self.composer.side_pictures.get(&dest).and_then(|e| e.pending);
        let stale = self.composer.side_pictures.get(&dest).and_then(|e| {
            e.kept
                .clone()
                .map(|pic| (e.kept_size, pic))
        });

        let main = self.main_clip();
        let on_screen = r.w > 0.
            && r.h > 0.
            && r.x + r.w > main.x
            && r.x < main.x + main.w
            && r.y + r.h > main.y
            && r.y < main.y + main.h;
        if on_screen && !self.composer.camera_busy && pending != Some(stamp) {
            let snapshot =
                self.composer
                    .store
                    .snapshot_seeded(&dest, conversation.as_ref(), true);
            let camera = match self.composer.camera.clone() {
                Some(cam) => cam,
                None => {
                    let cam = cx.new(|cx| {
                        let mut view = ComposerView::new(
                            dest.clone(),
                            Placement::Side,
                            snapshot.clone(),
                            self.theme.clone(),
                            window,
                            cx,
                        );
                        view.set_passive(true);
                        view
                    });
                    self.composer.camera = Some(cam.clone());
                    cam
                }
            };
            let prefs = self
                .model
                .as_ref()
                .and_then(|m| m.appearance.as_ref())
                .map(|a| a.providers.clone());
            let voice = self.composer.voice.clone();
            let voice_host = self.call_voice_host();
            let layout = camera.update(cx, |v, cx| {
                v.set_passive(true);
                v.set_target(dest.clone());
                v.set_snapshot(snapshot, cx);
                v.set_chat(facts, cx);
                v.voice = true;
                v.voice_host = voice_host;
                v.set_voice_facts(&voice, cx);
                v.tray = None;
                v.set_other_computer(None, cx);
                v.set_provider_prefs(prefs.as_ref(), cx);
                v.set_theme(self.theme.clone(), cx);
                v.set_frame(
                    FooterFrame {
                        width,
                        container_width: column_w,
                        column_height: column_h,
                    },
                    cx,
                );
                v.set_placement(Placement::Side, cx);
                v.prepare_layout(window, cx)
            });
            let height = layout.height.min(column_h);
            if self.side.pictures.metrics.is_none() && height > 0. {
                self.side.pictures.footer_said(height, 0., 0., window.zoom());
            }
            if height > 0. {
                let tx = self.side_camera_capture(dest, stamp, (width, height), window, cx);
                self.composer.captures.push(
                    capture_view(camera, false, tx)
                        .absolute()
                        .left_0()
                        .top_0()
                        .w(px(width))
                        .h(px(height))
                        .into_any_element(),
                );
                self.composer.camera_busy = true;
            }
            let rect = footer_rect(height);
            let matching_stale = stale.and_then(|((sw, sh), pic)| {
                ((sw - width).abs() < 1. && (sh - height).abs() < 1.).then_some(pic)
            });
            return Some((
                height,
                matching_stale
                    .map(|p| paint_picture_quad(rect, rect, w.opacity, Corners::all(px(0.)), p)),
            ));
        }

        // Camera is already shooting another tab this frame, or this tab's shot is in flight.
        if let Some(entry) = self.composer.side_pictures.get(&dest) {
            let height = entry.size.1.min(column_h);
            let rect = footer_rect(height);
            let matching_stale = stale.and_then(|((sw, sh), pic)| {
                ((sw - width).abs() < 1. && (sh - height).abs() < 1.).then_some(pic)
            });
            return Some((
                height,
                matching_stale
                    .map(|p| paint_picture_quad(rect, rect, w.opacity, Corners::all(px(0.)), p)),
            ));
        }
        None
    }
}
