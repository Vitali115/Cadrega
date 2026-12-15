//! The window-wide layers the shell draws itself: ⌘K, the image viewer and the common dialogs
//! (docs/shell.md, «Surfaces»). They were the overlay page's (`/?surface=overlay`,
//! OverlaySurface.tsx), a page kept open from the window's first frame so ⌘K would draw at
//! once: a renderer held for the app's whole life for three things a window draws.
//!
//! **Which layer is whose** is one function, `is_native_overlay`: the kinds in `NATIVE_KINDS`
//! are drawn here (with «Per dopo»'s two forms, form.rs); every other kind (the Usage panel,
//! the browser's popovers, the Widget viewer, a new Bot, a fork) is still the page's, opened
//! when one of them is asked for and let go after it (`Shell::web_overlay`, shell.rs). `Shell::overlay` stays the
//! one word for «a layer has the window» whoever draws it, so the keyboard's scene, the deck,
//! the notch and the popovers' stage read it as before.
//!
//! **Over the pages.** A page's layers are composed over everything GPUI draws in the window
//! (popover.rs), so a layer that covers the chat can only be another window: a clear one over
//! the whole of the shell's, its child (it moves, hides and changes Space with it), cut to its
//! corners, which takes the pointer and never the keyboard. The sheet's blur is the window
//! server's, of what is behind that window: the app itself, pages and all (window.rs).
//!
//! **The keys** stay in the shell's window, as for every popover: each of the layer's fields
//! (⌘K's query, a rename, a form's day, time and note) is a real `TextField` laid in the
//! shell's window where the sheet shows it, drawn clear there and mirrored in the sheet
//! (`textfield::mirror`), so the input method's candidates open at the caret; ⇥ and ⇧⇥ walk a
//! form's fields and never out of it; a layer with no field has a focus of its own. The keyboard's
//! scene still says «a layer»: no page has the keys meanwhile, and they go back where they
//! were when the layer closes (`Shell::follow_keyboard`).
use super::Shell;
use crate::kit::Theme;
use crate::textfield::{FieldEvent, FieldStyle, TextField};
use cadrega_core_client::{Client, Conversation};
use gpui::{
    AnyElement, AnyWindowHandle, App, AppContext as _, Context, Entity, EventEmitter, FocusHandle, Focusable, InteractiveElement, IntoElement, KeyDownEvent,
    ParentElement, RenderImage, Styled, Subscription, Window, div, prelude::FluentBuilder, px,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub(crate) mod dialog;
pub(crate) mod form;
pub(crate) mod palette;
#[cfg(test)]
mod tests;
mod view;
pub(crate) mod viewer;
mod window;

use dialog::{Decision, Dialog};
use form::Form;
use palette::Palette;
use viewer::Viewer;

/// The kinds of layer the shell draws itself. `confirm` and `error` are the shell's own
/// (`Shell::confirm`, `Shell::alert`): no page asks for them. `fork` is still the page's.
pub(crate) const NATIVE_KINDS: [&str; 9] = ["search", "image", "rename", "bot.rename", "bot.delete", "later.when", "later.note", "confirm", "error"];

/// THE boundary: whether a layer (`{kind, args}`) is drawn natively. Every other kind is the
/// overlay page's, opened on demand.
pub(crate) fn is_native_overlay(layer: &Value) -> bool {
    layer["kind"].as_str().is_some_and(|kind| NATIVE_KINDS.contains(&kind))
}

/// Whether the shell draws this layer now: a native kind, no Bot form in its place, and not
/// with `CADREGA_WEB_OVERLAY=1` (`web`), which gives every layer back to the page but the
/// shell's own `confirm` and `error`.
pub(crate) fn drawn_natively(layer: &Value, bot_form: bool, web: Option<&str>) -> bool {
    is_native_overlay(layer) && !bot_form && (matches!(layer["kind"].as_str(), Some("confirm" | "error")) || web != Some("1"))
}

/// A picture no larger than this on its longer side is kept as it is; a larger one is shrunk
/// to it (its own size still told, for the zoom's percent).
const PICTURE_SIDE: u32 = 4096;
/// How long the thumb over ⌘K's rows shows after they scrolled (`is-scrolling`).
const THUMB: Duration = Duration::from_millis(650);

pub(crate) enum Content {
    Palette(Palette),
    Viewer(Viewer),
    Dialog(Dialog),
    /// «Per dopo»'s forms (`later.when`, `later.note`).
    Form(Form),
}

/// The viewer's picture in front.
#[derive(Clone)]
pub(crate) enum Picture {
    Loading,
    Ready(Arc<RenderImage>),
    Failed,
}

/// The bytes that passed decode, with the format verified for those exact bytes.
#[derive(Clone)]
struct Source {
    raw: Arc<Vec<u8>>,
    format: gpui::ImageFormat,
}

/// What a layer asks of the window.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum LayerEvent {
    /// The layer is done.
    Close,
    /// A row of ⌘K chosen: the layer closes, then this.
    Run(palette::Run),
    /// A form saved: the sidebar's operations, tried in order. A refusal is said in the form,
    /// which stays as written; taken, the layer closes.
    Arrange(Vec<cadrega_sidebar::SidebarOp>),
}

/// A layer drawn natively: what it shows, and its part of the two windows (the sheet's draws
/// it, `view.rs`; the shell's types into it, `sink`).
pub(crate) struct Layer {
    pub(crate) content: Content,
    pub(crate) theme: Theme,
    /// The shell's window, in its logical pixels: the sheet's window covers it.
    pub(crate) size: (f32, f32),
    /// The fields typed in the shell's window, in ⇥'s order: ⌘K's query, a dialog's line, a
    /// form's day, time and note.
    pub(crate) fields: Vec<Entity<TextField>>,
    /// Which of them has the keys.
    pub(crate) focused: usize,
    /// The shell's window's focus while a layer with no field shows.
    focus: FocusHandle,
    client: Option<Client>,
    /// The viewer: the picture in front, and its bytes as the core gave them (for «Apri»,
    /// «Scarica» and «Copia»), by the image's id.
    pub(crate) picture: Picture,
    local_files: bool,
    fetching: bool,
    picture_window: Option<AnyWindowHandle>,
    retired: Vec<Arc<RenderImage>>,
    bytes: Option<Source>,
    /// A press that began beside the sheet (⌘K lets go when it also ends there), or on the
    /// viewer's stage (a click on nothing closes, under five points of travel).
    pub(crate) press: Option<(f32, f32)>,
    /// The picture held and moved: where the pointer was, and the pan then.
    pub(crate) drag: Option<((f32, f32), (f32, f32))>,
    /// The rows scrolled a moment ago: their thumb shows until then.
    pub(crate) scrolled: Option<Instant>,
    /// Where the sheet's backdrop was last put in the layer's window (view.rs `backdrop_probe`).
    pub(crate) backdrop: std::rc::Rc<std::cell::Cell<Option<window::Backdrop>>>,
    _field_events: Vec<Subscription>,
}

impl EventEmitter<LayerEvent> for Layer {}

impl Layer {
    pub(crate) fn new(content: Content, theme: Theme, size: (f32, f32), client: Option<Client>, cx: &mut Context<Self>) -> Self {
        let mut layer =
            Self { content, theme, size, fields: Vec::new(), focused: 0, focus: cx.focus_handle(), client, picture: Picture::Loading, local_files: crate::core::window().is_none(), fetching: false, picture_window: None, retired: Vec::new(), bytes: None, press: None, drag: None, scrolled: None, backdrop: Default::default(), _field_events: Vec::new() };
        cx.on_release(|layer, cx| layer.release_pictures(cx)).detach();
        // The field in the shell's window is drawn clear: the sheet shows its mirror.
        let clear = gpui::transparent_black();
        let hidden = |size| FieldStyle { text: clear, placeholder: clear, caret: clear, selection: clear, size };
        let fields: Vec<Entity<TextField>> = match &layer.content {
            Content::Palette(_) => vec![cx.new(|cx| TextField::new(cadrega_i18n::t("shell.dialog.searchAgentsCanvasFilesActions"), hidden(view::QUERY), cx).with_list())],
            Content::Dialog(d) => d.field.as_ref().map(|f| {
                let value = f.value.clone();
                cx.new(|cx| {
                    let mut field = TextField::new("", hidden(view::DIALOG_TEXT), cx);
                    // The whole of it selected, as the page's `select()`.
                    field.set_text(value, cx);
                    field
                })
            }).into_iter().collect(),
            // The first selected whole (the page's `select()`), the others with the caret at their end.
            Content::Form(form) => form.fields.iter().enumerate().map(|(at, f)| {
                let (value, placeholder) = (f.value.clone(), f.placeholder);
                cx.new(|cx| {
                    let mut field = TextField::new(placeholder, hidden(view::DIALOG_TEXT), cx);
                    if at == 0 { field.set_text(value, cx) } else { field.set_text_at_end(value, cx) }
                    field
                })
            }).collect(),
            Content::Viewer(_) => Vec::new(),
        };
        layer._field_events = fields.iter().enumerate().map(|(at, field)| cx.subscribe(field, move |layer, _, event: &FieldEvent, cx| layer.field_event(at, event, cx))).collect();
        layer.fields = fields;
        if matches!(layer.content, Content::Viewer(_)) {
            layer.fetch(cx);
        }
        layer
    }

    /// The layer's first field (⌘K's query, a dialog's line): what one with a single field types in.
    pub(crate) fn field(&self) -> Option<&Entity<TextField>> {
        self.fields.first()
    }

    /// The shell's window's focus while this layer shows: the field with the keys, or the
    /// layer's own.
    pub(crate) fn focus_target(&self, cx: &App) -> FocusHandle {
        self.fields.get(self.focused).map_or_else(|| self.focus.clone(), |field| field.read(cx).focus_handle(cx))
    }

    /// Every focus the layer may give the shell's window: its fields' and its own.
    pub(crate) fn focus_handles(&self, cx: &App) -> Vec<FocusHandle> {
        self.fields.iter().map(|field| field.read(cx).focus_handle(cx)).chain([self.focus.clone()]).collect()
    }

    /// The first field's text now.
    pub(crate) fn text(&self, cx: &App) -> String {
        self.field().map(|f| f.read(cx).text().to_string()).unwrap_or_default()
    }

    /// Every field's text now, in ⇥'s order.
    pub(crate) fn texts(&self, cx: &App) -> Vec<String> {
        self.fields.iter().map(|f| f.read(cx).text().to_string()).collect()
    }

    /// The keys to the field `at` (⇥, ⇧⇥, a press in it, a field found wrong); `select`, the
    /// whole of it selected, as a browser's ⇥ selects what it enters. The shell's window
    /// follows on its next frame (`Shell::follow_keyboard`), or at once from a key (`sink`).
    pub(crate) fn focus_field(&mut self, at: usize, select: bool, cx: &mut Context<Self>) {
        let Some(field) = self.fields.get(at).cloned() else { return };
        self.focused = at;
        if select {
            field.update(cx, |field, cx| {
                let text = field.text().to_string();
                field.set_text(text, cx);
            });
        }
        cx.notify();
    }

    /// The window's theme and size, each frame: drawn again only when one changed.
    pub(crate) fn sync(&mut self, theme: Option<&Theme>, size: (f32, f32), cx: &mut Context<Self>) {
        if let Some(theme) = theme {
            self.theme = theme.clone();
            cx.notify();
        }
        if self.size != size {
            self.size = size;
            cx.notify();
        }
    }

    /// The chats changed while ⌘K shows: its rows again, the query and the filter kept.
    pub(crate) fn set_chats(&mut self, chats: &[Conversation], now: f64, cx: &mut Context<Self>) {
        let height = self.panel_height();
        let Content::Palette(palette) = &mut self.content else { return };
        let (query, filter, front) = (palette.query.clone(), palette.filter, palette.chosen().map(|item| item.id.clone()));
        let mut next = Palette::new(palette::items(chats, true, now));
        next.filter = filter;
        next.set_query(&query);
        next.groups = palette::groups(&next.items, &query, filter);
        // The row in front stays the one it was, where it still shows.
        if let Some(at) = front.and_then(|id| next.rows().position(|item| next.items[item].id == id)) {
            next.active = at;
        }
        // Where the rows were, as far as there still are rows.
        next.scroll = palette.scroll;
        next.scroll_by(0., height);
        *palette = next;
        cx.notify();
    }

    /// How tall ⌘K's panel of rows is now.
    pub(crate) fn panel_height(&self) -> f32 {
        (palette::sheet_rect(self.size)[3] - palette::FIELD - palette::FILTERS_BAND - palette::FOOT).max(0.)
    }

    fn field_event(&mut self, at: usize, event: &FieldEvent, cx: &mut Context<Self>) {
        let height = self.panel_height();
        match (&mut self.content, event) {
            (Content::Form(form), FieldEvent::Changed { text, .. }) => {
                // Pasted lines as one, and no more than its `maxLength`.
                if let (Some(fixed), Some(field)) = (form.fixed(at, text), self.fields.get(at).cloned()) {
                    field.update(cx, |field, cx| field.set_text_at_end(fixed, cx));
                }
                form.edited(at);
                cx.notify();
            }
            (Content::Form(_), FieldEvent::Submit(_)) => self.confirm(cx),
            (Content::Palette(palette), FieldEvent::Changed { text, .. }) => {
                palette.set_query(text);
                cx.notify();
            }
            (Content::Palette(palette), FieldEvent::Up) => {
                palette.move_active(-1, height);
                cx.notify();
            }
            (Content::Palette(palette), FieldEvent::Down) => {
                palette.move_active(1, height);
                cx.notify();
            }
            (Content::Palette(_), FieldEvent::Submit(_)) => self.choose(None, cx),
            (Content::Dialog(dialog), FieldEvent::Changed { text, .. }) => {
                // `maxLength`: what is typed or pasted past it does not go in.
                if let (Some(cut), Some(field)) = (dialog.limited(text), self.fields.first().cloned()) {
                    field.update(cx, |field, cx| field.set_text_at_end(cut, cx));
                }
                if dialog.error.take().is_some() {
                    cx.notify();
                }
                cx.notify();
            }
            (Content::Dialog(_), FieldEvent::Submit(_)) => self.confirm(cx),
            (_, FieldEvent::Cancel) => self.cancel(cx),
            _ => {}
        }
    }

    // ── ⌘K ──────────────────────────────────────────────────────────────────────

    /// A row chosen (`select`): the one given, or the one in front. The layer closes, then the
    /// row does what it does.
    pub(crate) fn choose(&mut self, row: Option<usize>, cx: &mut Context<Self>) {
        let Content::Palette(palette) = &mut self.content else { return };
        if let Some(row) = row {
            palette.hover(row);
        }
        let Some(run) = palette.chosen().map(|item| item.run.clone()) else { return };
        cx.emit(LayerEvent::Run(run));
    }

    pub(crate) fn hover_row(&mut self, row: usize, cx: &mut Context<Self>) {
        if let Content::Palette(palette) = &mut self.content
            && palette.hover(row)
        {
            cx.notify();
        }
    }

    pub(crate) fn set_filter(&mut self, filter: palette::Filter, cx: &mut Context<Self>) {
        if let Content::Palette(palette) = &mut self.content {
            palette.set_filter(filter);
            cx.notify();
        }
    }

    /// Two fingers over the rows.
    pub(crate) fn scroll_rows(&mut self, dy: f32, cx: &mut Context<Self>) {
        let height = self.panel_height();
        let Content::Palette(palette) = &mut self.content else { return };
        if palette.scroll_by(dy, height) {
            let until = Instant::now() + THUMB;
            self.scrolled = Some(until);
            cx.notify();
            cx.spawn(async move |layer, cx| {
                cx.background_executor().timer(THUMB).await;
                let _ = layer.update(cx, |layer, cx| {
                    if layer.scrolled == Some(until) {
                        layer.scrolled = None;
                        cx.notify();
                    }
                });
            })
            .detach();
        }
    }

    // ── Dialogs ─────────────────────────────────────────────────────────────────

    /// The dialog's action (Invio, its button): what it decides is sent to the core, and the
    /// dialog closes when the core has done it; a refusal is said in the dialog, or in its
    /// place where there is nothing to correct.
    pub(crate) fn confirm(&mut self, cx: &mut Context<Self>) {
        if matches!(self.content, Content::Form(_)) {
            let texts = self.texts(cx);
            let Content::Form(form) = &mut self.content else { return };
            match form.decide(&texts, form.now()) {
                // Said under the field, and the keys back in it; nothing is sent.
                form::Decision::Wrong { field, error } => {
                    form.problem = Some((Some(field), error.to_string()));
                    self.focus_field(field, false, cx);
                }
                form::Decision::Arrange(ops) => cx.emit(LayerEvent::Arrange(ops)),
            }
            return;
        }
        let text = self.text(cx);
        let Content::Dialog(dialog) = &mut self.content else { return };
        match dialog.decide(&text) {
            Decision::Nothing => {}
            Decision::Close => cx.emit(LayerEvent::Close),
            Decision::Send(call) => {
                let Some(client) = self.client.clone() else {
                    // No core (a staged window): nothing to ask, the dialog is done.
                    return cx.emit(LayerEvent::Close);
                };
                dialog.busy = true;
                dialog.error = None;
                cx.notify();
                let answer = client.call(&call.method, call.params);
                cx.spawn(async move |layer, cx| {
                    let answer = answer.await;
                    let _ = layer.update(cx, |layer, cx| layer.answered(answer.err().map(|e| e.to_string()), cx));
                })
                .detach();
            }
        }
    }

    /// The window refused a form's save: its words in the form, which stays as written.
    pub(crate) fn refused(&mut self, words: &str, cx: &mut Context<Self>) {
        if let Content::Form(form) = &mut self.content {
            form.refused(words);
            cx.notify();
        }
    }

    /// The core answered the dialog's request: done, or refused with these words.
    pub(crate) fn answered(&mut self, refused: Option<String>, cx: &mut Context<Self>) {
        let Content::Dialog(dialog) = &mut self.content else { return };
        dialog.busy = false;
        match refused {
            None => cx.emit(LayerEvent::Close),
            // A field to correct: the words under it, the dialog still there.
            Some(words) if dialog.field.is_some() => dialog.error = Some(words),
            Some(words) => *dialog = Dialog::failed(&words),
        }
        cx.notify();
    }

    /// Esc, «Annulla», the viewer's «×», a press beside the sheet: the layer let go, unless a
    /// dialog's request is on its way.
    pub(crate) fn cancel(&mut self, cx: &mut Context<Self>) {
        if let Content::Dialog(dialog) = &self.content
            && !dialog.can_cancel()
        {
            return;
        }
        cx.emit(LayerEvent::Close);
    }

    // ── The viewer ──────────────────────────────────────────────────────────────

    fn release_pictures(&mut self, cx: &mut App) {
        if let Picture::Ready(old) = std::mem::replace(&mut self.picture, Picture::Loading) {
            self.retired.push(old);
        }
        let retired = std::mem::take(&mut self.retired);
        cx.defer(move |cx| {
            for old in retired { cx.drop_image(old, None); }
        });
    }

    fn retire_picture(&mut self, cx: &mut Context<Self>) {
        let Picture::Ready(old) = std::mem::replace(&mut self.picture, Picture::Loading) else { return };
        let Some(handle) = self.picture_window else { return }; // Never drawn in a viewer window.
        self.retired.push(old);
        let layer = cx.weak_entity();
        gpui::App::defer(cx, move |cx| {
            let _ = handle.update(cx, |_, window, _| {
                window.on_next_frame(move |window, cx| {
                    let _ = layer.update(cx, |layer, _| {
                        for old in layer.retired.drain(..) { let _ = window.drop_image(old); }
                    });
                });
                window.refresh();
            });
        });
    }

    /// Read and decode one selection at a time; keep only the latest requested id.
    fn fetch(&mut self, cx: &mut Context<Self>) {
        let Content::Viewer(viewer) = &mut self.content else { return };
        let image = viewer.image().clone();
        viewer.natural = None;
        self.retire_picture(cx);
        self.bytes = None;
        cx.notify();
        let Some(client) = self.client.clone() else {
            self.picture = Picture::Failed;
            return;
        };
        if self.fetching { return; }
        self.fetching = true;
        // The core starts a thread when attachment() is called. Hold the permit until both
        // read and decode finish, even if the viewer closes and another opens in the meantime.
        static SLOT: futures::lock::Mutex<()> = futures::lock::Mutex::new(());
        cx.spawn(async move |layer, cx| {
            let permit = SLOT.lock().await;
            let current = layer.update(cx, |layer, _| matches!(&layer.content, Content::Viewer(v) if v.image().id == image.id));
            let read = if matches!(current, Ok(true)) {
                match client.attachment(&image.id, 32 << 20).await {
                    Ok(raw) => cx.background_spawn(async move {
                        let decoded = decode_picture(&raw, &image.kind)?;
                        Some((decoded.0, decoded.1, Source { raw: Arc::new(raw), format: gpui::ImageFormat::from_mime_type(&image.kind)? }))
                    }).await,
                    Err(_) => None,
                }
            } else { None };
            drop(permit);
            let _ = layer.update(cx, |layer, cx| {
                layer.fetching = false;
                if matches!(&layer.content, Content::Viewer(v) if v.image().id != image.id) {
                    layer.fetch(cx);
                } else {
                    layer.fetched(&image.id, read, cx);
                }
            });
        })
        .detach();
    }

    /// The picture of `id` as it was read, if it is still the one in front.
    fn fetched(&mut self, id: &str, read: Option<(Arc<RenderImage>, (f32, f32), Source)>, cx: &mut Context<Self>) {
        let Content::Viewer(viewer) = &mut self.content else { return };
        if viewer.image().id != id {
            return;
        }
        match read {
            Some((picture, size, bytes)) => {
                viewer.natural = Some(size);
                self.picture = Picture::Ready(picture);
                self.bytes = Some(bytes);
            }
            None => self.picture = Picture::Failed,
        }
        cx.notify();
    }

    pub(crate) fn viewer_key(&mut self, key: viewer::Key, cx: &mut Context<Self>) {
        let size = self.size;
        let Content::Viewer(viewer) = &mut self.content else { return };
        match key {
            viewer::Key::Close => return self.cancel(cx),
            viewer::Key::Step(direction) => viewer.step(direction, size),
            viewer::Key::Fit => viewer.zoom_to(None, size),
            viewer::Key::Pan(dx, dy) => {
                viewer.pan_by(dx as f32 * viewer::ARROW_PAN, dy as f32 * viewer::ARROW_PAN, size);
            }
            viewer::Key::Go(step) => {
                viewer.go(step as isize);
                return self.fetch(cx);
            }
        }
        cx.notify();
    }

    /// «Apri»: the picture in the app the system opens its kind with, from a copy under the
    /// system's temporary folder (the core keeps attachments by id, with no name to open).
    pub(crate) fn open_picture(&mut self, cx: &mut Context<Self>) {
        // A Collaudo in the background shows nothing of another app's.
        if crate::collaudo::background() {
            return;
        }
        if !self.local_file_action(cx) { return; }
        let Some(source) = self.bytes.clone() else { return };
        cx.spawn(async move |_, cx| {
            let written = cx.background_spawn(async move {
                let folder = crate::installation::run_folder()?;
                private_picture(folder, source.format, &source.raw)
            }).await;
            let _ = cx.update(|cx| match written {
                Ok(path) => cx.open_with_system(&path),
                Err(error) => viewer_error(&error.to_string(), cx),
            });
        }).detach();
    }

    fn local_file_action(&mut self, cx: &mut Context<Self>) -> bool {
        if !self.local_files {
            self.release_pictures(cx);
            self.bytes = None;
            self.content = Content::Dialog(Dialog::failed(cadrega_i18n::t("shell.dialog.openingOrSavingALocal")));
            cx.notify();
            return false;
        }
        true
    }

    /// «Scarica»: the system's save panel, on the Downloads folder with the picture's name.
    pub(crate) fn save_picture(&mut self, cx: &mut Context<Self>) {
        if crate::collaudo::background() || !self.local_file_action(cx) {
            return;
        }
        let (Content::Viewer(viewer), Some(source)) = (&self.content, self.bytes.clone()) else { return };
        let folder = std::env::var_os("HOME").map(|home| std::path::PathBuf::from(home).join("Downloads")).unwrap_or_else(std::env::temp_dir);
        let chosen = cx.prompt_for_new_path(&folder, Some(&file_name(&viewer.image().name, source.format)));
        cx.spawn(async move |_, cx| {
            let path = match chosen.await {
                Ok(Ok(Some(path))) => path,
                Ok(Err(error)) => {
                    let _ = cx.update(|cx| viewer_error(&error.to_string(), cx));
                    return;
                }
                _ => return,
            };
            let started = cx.update(|cx| start_save(cx, move || atomic_save(&path, |file| std::io::Write::write_all(file, &source.raw))));
            let (barrier, done) = match started {
                Ok(Ok(started)) => started,
                Ok(Err(error)) => {
                    let _ = cx.update(|cx| viewer_error(&error.to_string(), cx));
                    return;
                }
                Err(_) => return, // App has already quit; no worker was started.
            };
            let result = done.await.unwrap_or_else(|_| Err(std::io::Error::other(cadrega_i18n::t("shell.dialog.writeInterrupted"))));
            drop(barrier);
            if let Err(error) = result {
                let _ = cx.update(|cx| viewer_error(&error.to_string(), cx));
            }
        }).detach();
    }

    /// «Copia»: the picture itself on the clipboard.
    pub(crate) fn copy_picture(&mut self, cx: &mut Context<Self>) {
        let Some(source) = &self.bytes else { return };
        cx.write_to_clipboard(gpui::ClipboardItem::new_image(&gpui::Image::from_bytes(source.format, source.raw.to_vec())));
    }

    // ── The keys, in the shell's window ─────────────────────────────────────────

    /// A key the field did not take (⌘K), or any key of a layer with no field: true if it was
    /// the layer's.
    pub(crate) fn key_down(&mut self, event: &KeyDownEvent, cx: &mut Context<Self>) -> bool {
        let stroke = &event.keystroke;
        let m = &stroke.modifiers;
        match &mut self.content {
            Content::Palette(palette) => {
                // ⌥← ⌥→, ⌃⇥ ⌃⇧⇥, ⌃⌥⌘[ ⌃⌥⌘]: the filter before or after.
                let step = match stroke.key.as_str() {
                    "left" if m.alt && !m.platform && !m.control => -1,
                    "right" if m.alt && !m.platform && !m.control => 1,
                    "tab" if m.control && !m.platform && !m.alt => {
                        if m.shift { -1 } else { 1 }
                    }
                    "[" if m.control && m.alt && m.platform => -1,
                    "]" if m.control && m.alt && m.platform => 1,
                    _ => return false,
                };
                palette.move_filter(step);
                cx.notify();
                true
            }
            Content::Viewer(viewer) => {
                if m.platform || m.control || m.alt {
                    return false;
                }
                let Some(key) = viewer::key(viewer, &stroke.key) else { return false };
                self.viewer_key(key, cx);
                true
            }
            Content::Dialog(_) => {
                if m.platform || m.control || m.alt {
                    return false;
                }
                match stroke.key.as_str() {
                    "enter" => self.confirm(cx),
                    "escape" => self.cancel(cx),
                    _ => return false,
                }
                true
            }
            // ⇥ and ⇧⇥ walk the form's fields round, never out to a page or the window.
            Content::Form(_) => {
                let count = self.fields.len();
                if m.platform || m.control || m.alt || stroke.key != "tab" || count == 0 {
                    return false;
                }
                let next = if m.shift { (self.focused + count - 1) % count } else { (self.focused + 1) % count };
                self.focus_field(next, true, cx);
                true
            }
        }
    }

    /// The layer's part of the shell's window: its field where the sheet shows it, drawn clear,
    /// or the focus of a layer with none; the keys that are the layer's stop here.
    pub(crate) fn sink(layer: &Entity<Layer>, cx: &App) -> AnyElement {
        let this = layer.read(cx);
        let keys = {
            let layer = layer.clone();
            move |event: &KeyDownEvent, window: &mut Window, cx: &mut App| {
                if layer.update(cx, |layer, cx| layer.key_down(event, cx)) {
                    cx.stop_propagation();
                    // ⇥ moved the keys to another field: theirs from the next key on.
                    let target = layer.read(cx).focus_target(cx);
                    if !target.is_focused(window) {
                        window.focus(&target);
                    }
                }
            }
        };
        let zoom = |direction: Option<i8>| {
            let layer = layer.clone();
            move |cx: &mut App| {
                layer.update(cx, |layer, cx| match direction {
                    Some(d) => layer.viewer_key(viewer::Key::Step(d), cx),
                    None => layer.viewer_key(viewer::Key::Fit, cx),
                })
            }
        };
        let viewer = matches!(this.content, Content::Viewer(_));
        let (zoom_in, zoom_out, actual) = (zoom(Some(1)), zoom(Some(-1)), zoom(None));
        let base = div()
            .id("native-overlay-keys")
            .absolute()
            .on_key_down(keys)
            // ⌘+ ⌘− ⌘0 are the picture's while the viewer shows, as the app hands them to its
            // viewer (ImageViewer.tsx `onZoom`); else the window's zoom as ever.
            .when(viewer, |d| {
                d.on_action(move |_: &crate::app::ZoomIn, _, cx| zoom_in(cx))
                    .on_action(move |_: &crate::app::ZoomOut, _, cx| zoom_out(cx))
                    .on_action(move |_: &crate::app::ActualSize, _, cx| actual(cx))
            });
        use crate::kit::text::Typeset;
        let font = this.theme.font;
        let rects = view::field_rects(this);
        match (&this.fields[..], &rects[..]) {
            ([field], [[x, y, w, h]]) => {
                base.left(px(*x)).top(px(*y)).w(px(*w)).h(px(*h)).flex().items_center().typeset(view::field_type(this), font).child(field.clone()).into_any_element()
            }
            // A form's fields, each where the sheet shows it.
            (fields, rects) if fields.len() > 1 && fields.len() == rects.len() => base
                .left_0()
                .top_0()
                .size_0()
                .children(fields.iter().zip(rects).map(|(field, [x, y, w, h])| {
                    div().absolute().left(px(*x)).top(px(*y)).w(px(*w)).h(px(*h)).flex().items_center().typeset(view::field_type(this), font).child(field.clone())
                }))
                .into_any_element(),
            _ => base.left_0().top_0().size_0().track_focus(&this.focus).into_any_element(),
        }
    }
}

const DECODE_BYTES: u64 = 64 << 20;
const MAX_IMAGE_SIDE: u32 = 16384;
const MAX_GIF_FRAMES: usize = 120;

fn pixel_bytes(w: u32, h: u32) -> Option<u64> {
    (w > 0 && h > 0 && w <= MAX_IMAGE_SIDE && h <= MAX_IMAGE_SIDE)
        .then(|| u64::from(w) * u64::from(h) * 4)
        .filter(|bytes| *bytes <= DECODE_BYTES)
}

// Walk GIF block lengths without expanding LZW data. Frame buffers are composed onto the
// logical screen, so even a one-pixel update counts as a full screen in the retained image.
fn gif_budget(data: &[u8]) -> Option<usize> {
    fn table(flags: u8) -> usize {
        if flags & 0x80 == 0 { 0 } else { 3 << (1 + (flags & 7)) }
    }
    fn word(data: &[u8], at: usize) -> Option<u32> {
        Some(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?).into())
    }
    let (w, h) = (word(data, 6)?, word(data, 8)?);
    let bytes = pixel_bytes(w, h)?;
    let mut at = 13 + table(*data.get(10)?);
    let mut count = 0;
    loop {
        match *data.get(at)? {
            0x3b => return (count > 0).then_some(count),
            0x21 => at += 2, // extension introducer and label
            0x2c => {
                let (left, top) = (word(data, at + 1)?, word(data, at + 3)?);
                let (fw, fh) = (word(data, at + 5)?, word(data, at + 7)?);
                count += 1;
                if fw == 0 || fh == 0 || left + fw > w || top + fh > h ||
                    count > MAX_GIF_FRAMES || bytes * count as u64 > DECODE_BYTES { return None; }
                at += 11 + table(*data.get(at + 9)?); // descriptor, palette, LZW code size
            }
            _ => return None,
        }
        loop {
            let len = *data.get(at)? as usize;
            at += 1 + len;
            if len == 0 { break; }
        }
    }
}

fn decode_picture(raw: &[u8], kind: &str) -> Option<(Arc<RenderImage>, (f32, f32))> {
    use image::{AnimationDecoder, ImageDecoder, ImageFormat as F};
    use std::io::Cursor;
    if kind == "image/svg+xml" {
        if raw.len() > 512 << 10 { return None; }
        // Never inflate a compressed SVG or resolve embedded/external raster images.
        let mut options = resvg::usvg::Options::default();
        options.image_href_resolver.resolve_data = Box::new(|_, _, _| None);
        options.image_href_resolver.resolve_string = Box::new(|_, _| None);
        let tree = resvg::usvg::Tree::from_str(std::str::from_utf8(raw).ok()?, &options).ok()?;
        if !tree.filters().is_empty() { return None; }
        let (w, h) = (tree.size().width(), tree.size().height());
        let scale = (2048. / w.max(h)).min(1.);
        let (dw, dh) = ((w * scale).round().max(1.) as u32, (h * scale).round().max(1.) as u32);
        let mut pixels = resvg::tiny_skia::Pixmap::new(dw, dh)?;
        resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(scale, scale), &mut pixels.as_mut());
        let rgba = image::RgbaImage::from_raw(dw, dh, pixels.take())?;
        return Some((Arc::new(RenderImage::new(smallvec::smallvec![bgra(image::Frame::new(rgba))])), (w, h)));
    }
    let expected = match kind {
        "image/png" => F::Png,
        "image/jpeg" | "image/jpg" => F::Jpeg,
        "image/webp" => F::WebP,
        "image/gif" => F::Gif,
        "image/tiff" => F::Tiff,
        "image/bmp" => F::Bmp,
        _ => return None,
    };
    if image::guess_format(raw).ok()? != expected { return None; }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_SIDE);
    limits.max_image_height = Some(MAX_IMAGE_SIDE);
    limits.max_alloc = Some(DECODE_BYTES);
    let mut reader = image::ImageReader::with_format(Cursor::new(raw), expected);
    reader.limits(limits.clone());
    let decoder = reader.into_decoder().ok()?;
    let (w, h) = decoder.dimensions();
    pixel_bytes(w, h)?;
    if decoder.total_bytes() > DECODE_BYTES { return None; }
    let frames: smallvec::SmallVec<[image::Frame; 1]> = if expected == F::Gif {
        drop(decoder);
        let count = gif_budget(raw)?;
        let mut decoder = image::codecs::gif::GifDecoder::new(Cursor::new(raw)).ok()?;
        decoder.set_limits(limits).ok()?;
        let mut frames = smallvec::SmallVec::new();
        for frame in decoder.into_frames().take(count) { frames.push(bgra(frame.ok()?)); }
        if frames.len() != count { return None; }
        frames
    } else {
        let rgba = image::DynamicImage::from_decoder(decoder).ok()?.into_rgba8();
        smallvec::smallvec![bgra(image::Frame::new(rgba))]
    };
    let picture = Arc::new(RenderImage::new(frames));
    Some((crate::timeline::budget::shrink(picture, PICTURE_SIDE), (w as f32, h as f32)))
}

fn bgra(mut frame: image::Frame) -> image::Frame {
    for pixel in frame.buffer_mut().chunks_exact_mut(4) { pixel.swap(0, 2); }
    frame
}

fn viewer_error(message: &str, cx: &mut App) {
    eprintln!("viewer: {message}");
    if let Some(window) = crate::app::shell_window(cx) {
        let message = message.to_owned();
        cx.defer(move |cx| {
            let _ = window.update(cx, |shell, _, cx| {
                shell.alert(cadrega_i18n::t("shell.dialog.actionFailed"), &message);
                cx.notify();
            });
        });
    }
}

fn start_save(cx: &App, write: impl FnOnce() -> std::io::Result<()> + Send + 'static)
    -> std::io::Result<(Subscription, futures::channel::oneshot::Receiver<std::io::Result<()>>)> {
    let (send, done) = futures::channel::oneshot::channel();
    let worker = std::thread::Builder::new().name("viewer-save".into()).spawn(move || {
        let _ = send.send(write());
    })?;
    // The writer only needs the filesystem. Joining before GPUI tears down its executors
    // also covers a slow sync or rename that outlasts GPUI's async shutdown deadline.
    let mut worker = Some(worker);
    let barrier = cx.on_app_quit(move |_| {
        if let Some(worker) = worker.take() { let _ = worker.join(); }
        async {}
    });
    Ok((barrier, done))
}

fn atomic_save(path: &std::path::Path, write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>) -> std::io::Result<()> {
    let parent = path.parent().ok_or_else(|| std::io::Error::other(cadrega_i18n::t("shell.dialog.invalidPath")))?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    write(temp.as_file_mut())?;
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    Ok(())
}

fn private_picture(folder: &std::path::Path, format: gpui::ImageFormat, bytes: &[u8]) -> std::io::Result<std::path::PathBuf> {
    use std::io::Write;
    // The MIME was checked against the decoder before these bytes were admitted.
    let mut file = tempfile::Builder::new().prefix("immagine-").suffix(extension(format)).tempfile_in(folder)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    let (_, path) = file.keep()?;
    Ok(path)
}

fn extension(format: gpui::ImageFormat) -> &'static str {
    use gpui::ImageFormat::*;
    match format {
        Jpeg => ".jpg", Gif => ".gif", Webp => ".webp", Svg => ".svg",
        Bmp => ".bmp", Tiff => ".tiff", Png => ".png",
    }
}

/// A name with nothing a path reads: letters, digits, `.`, `-`, `_` and spaces, the rest `_`.
fn safe_name(name: &str) -> String {
    let safe: String = name.chars().map(|c| if c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') { c } else { '_' }).collect();
    let safe = safe.trim_matches(['.', ' ']).to_string();
    if safe.is_empty() { cadrega_i18n::t("shell.dialog.image").into() } else { safe }
}

/// The picture's name as a file's: its own, with its kind's extension when it has none.
fn file_name(name: &str, format: gpui::ImageFormat) -> String {
    let name = safe_name(name);
    let ext = extension(format);
    if name.to_ascii_lowercase().ends_with(ext) { return name; }
    format!("{}{ext}", std::path::Path::new(&name).file_stem().and_then(|s| s.to_str()).unwrap_or(cadrega_i18n::t("shell.dialog.image")))
}

// ── The window's side ───────────────────────────────────────────────────────────

/// The native layer that shows: its entity, its window over the shell's, and what it was last
/// told of the shell's.
struct Open {
    /// The layer's identity (`Shell::overlay_layer`): another layer is another entity.
    id: u64,
    layer: Entity<Layer>,
    /// Its window was asked for (`native_overlay_sync`): opened, or refused.
    windowed: bool,
    /// None until the frame that made the layer is over, and in a Collaudo in the background,
    /// which shows no window: the layer still has the keys.
    handle: Option<AnyWindowHandle>,
    size: (f32, f32),
    style_rev: u64,
    locale_gen: u64,
    chats_rev: (u64, usize),
    _events: Subscription,
}

/// The shell's native layer, and the focus it took and gives back.
#[derive(Default)]
pub(crate) struct Native {
    open: Option<Open>,
    confirmation: Option<(u64, dialog::Call)>,
    /// The windows of layers that closed, taken off the screen once the frame is over.
    closing: Vec<AnyWindowHandle>,
    /// What had the window's focus when a native layer first took it (None: nothing had it).
    took: Option<Option<FocusHandle>>,
    /// The focuses of the last native layer that had the window's: its fields' and its own.
    last: Vec<FocusHandle>,
    /// The window's work of this frame is on its way (`native_overlay_sync`).
    syncing: bool,
}

impl Native {
    /// The layer that shows, for the tests.
    #[cfg(test)]
    pub(crate) fn layer(&self) -> Option<&Entity<Layer>> {
        self.open.as_ref().map(|open| &open.layer)
    }

    /// Its window over the shell's, where one was opened.
    #[cfg(test)]
    pub(crate) fn window(&self) -> Option<AnyWindowHandle> {
        self.open.as_ref().and_then(|open| open.handle)
    }
}

impl Shell {
    /// The layer that shows, if the shell draws it: a native kind, with no Bot form in its
    /// place, and not with `CADREGA_WEB_OVERLAY=1` (every layer the page's, as before).
    pub(crate) fn native_overlay(&self) -> Option<&Value> {
        self.overlay.as_ref().filter(|layer| drawn_natively(layer, self.bot.form.is_some(), crate::switches::web_overlay()))
    }

    /// The layer that shows, if the overlay page draws it (`/?surface=overlay`): every kind
    /// the shell does not draw, while the page that shows it is this Mac's (a new Bot on a
    /// paired Computer has that Computer's page: bot/visit.rs).
    pub(crate) fn web_overlay(&self) -> Option<&Value> {
        if self.native_overlay().is_some() || self.bot_overlay_page() != super::OVERLAY {
            return None;
        }
        self.overlay.as_ref()
    }

    /// A confirmation, drawn natively: `request` (`{method, params}`) is sent to this Mac's
    /// core when the person confirms.
    #[allow(dead_code)] // The shell's own API for what it asks: no caller on the line yet.
    pub(crate) fn confirm(&mut self, title: &str, body: Option<&str>, action: &str, danger: bool, request: Option<dialog::Call>) {
        self.show_overlay(json!({ "kind": "confirm", "args": { "title": title, "body": body, "action": action, "danger": danger } }));
        self.native_overlay.confirmation = request.map(|call| (self.overlay_layer, call));
    }

    /// What went wrong, drawn natively, with one button.
    pub(crate) fn alert(&mut self, title: &str, message: &str) {
        self.show_overlay(json!({ "kind": "error", "args": { "title": title, "message": message } }));
    }

    /// What a native layer shows, from what the window knows now: None for a layer with
    /// nothing to show (a chat this Mac's core does not have, no image), which then closes.
    fn native_content(&mut self, layer: &Value) -> Option<Content> {
        let chats: &[Conversation] = self.model.as_ref().map_or(&[], |m| m.state.conversations.as_slice());
        let args = &layer["args"];
        match layer["kind"].as_str()? {
            "search" => Some(Content::Palette(Palette::new(palette::items(chats, true, now_ms())))),
            "image" => viewer::images(args).map(|(images, index)| Content::Viewer(Viewer::new(images, index))),
            "confirm" => {
                let mut dialog = Dialog::confirm(args)?;
                if let Some((id, call)) = self.native_overlay.confirmation.take()
                    && Some(id) == layer["layer"].as_u64() {
                    dialog.act = dialog::Act::Call(Some(call));
                }
                Some(Content::Dialog(dialog))
            }
            // «Per dopo»'s forms, from the arrangement as this window shows it, at its clock.
            kind @ ("later.when" | "later.note") => {
                form::of(kind, args, chats, &self.sidebar.replica.doc, self.now(), crate::sidebar::later::offered()).map(Content::Form)
            }
            kind => dialog::of(kind, args, chats).map(Content::Dialog),
        }
    }

    /// Each frame: the native layer as `Shell::overlay` says it. The layer itself (what it
    /// shows, its field, its focus) is made and let go here, before the keyboard follows in
    /// this same frame: GPUI draws a window that changed before it gives it a key, so a key
    /// pressed right after ⌘K is the layer's already. Its window is only decided here: a window
    /// is neither opened nor closed while one is drawn (GPUI's elements of the frame would go
    /// with the new window's first draw), so it follows once the frame is over
    /// (`native_overlay_sync`), as the Riepilogo's card does (panel/activity.rs). Whatever sets
    /// or clears the layer (a request, ⌘K again, a chat leaving) is followed here, as the
    /// page's context was.
    pub(crate) fn native_overlay_frame(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let wanted = self.native_overlay().cloned();
        let wanted_id = wanted.as_ref().map(|layer| layer["layer"].as_u64().unwrap_or(0));
        if self.native_overlay.open.as_ref().is_some_and(|open| Some(open.id) != wanted_id)
            && let Some(open) = self.native_overlay.open.take()
        {
            open.layer.update(cx, |layer, cx| layer.release_pictures(cx));
            self.native_overlay.closing.extend(open.handle);
        }
        let size = (self.frame.width, self.frame.height);
        if let (Some(layer), None) = (&wanted, &self.native_overlay.open) {
            match self.native_content(layer) {
                Some(content) => {
                    let id = wanted_id.unwrap_or(0);
                    let (theme, client) = (self.theme.clone(), self.model.as_ref().map(|m| m.client.clone()));
                    let entity = cx.new(|cx| Layer::new(content, theme, size, client, cx));
                    let events = cx.subscribe(&entity, move |shell, _, event: &LayerEvent, cx| shell.native_overlay_event(id, event, cx));
                    let chats_rev = self.model.as_ref().map_or((0, 0), |m| m.chats_rev());
                    self.native_overlay.open = Some(Open { id, layer: entity, windowed: false, handle: None, size, style_rev: self.style_rev, locale_gen: cadrega_i18n::locale_gen(), chats_rev, _events: events });
                }
                // Nothing to show: the layer is let go, as the page's lets go of a chat it cannot find.
                None => {
                    self.overlay = None;
                    cx.notify();
                }
            }
        }
        let open = self.native_overlay.open.as_ref();
        let window_work = !self.native_overlay.closing.is_empty() || open.is_some_and(|open| !open.windowed || (open.handle.is_some() && open.size != size));
        if window_work && !std::mem::replace(&mut self.native_overlay.syncing, true) {
            cx.defer_in(window, |shell, window, cx| {
                shell.native_overlay.syncing = false;
                shell.native_overlay_sync(window, cx);
            });
        }
        let (style_rev, chats_rev) = (self.style_rev, self.model.as_ref().map_or((0, 0), |m| m.chats_rev()));
        let locale_gen = cadrega_i18n::locale_gen();
        let translated = self.native_overlay.open.as_ref().is_some_and(|open| open.locale_gen != locale_gen);
        // Renew a dialog's labels without replacing its pending action, focus or edited fields.
        let words = wanted.as_ref().filter(|layer| translated && !matches!(layer["kind"].as_str(), Some("image" | "search")))
            .and_then(|layer| self.native_content(layer));
        let Some(open) = self.native_overlay.open.as_mut() else { return };
        if translated {
            open.locale_gen = locale_gen;
            open.layer.update(cx, |layer, cx| {
                match (&mut layer.content, words) {
                    (Content::Palette(_), _) => {
                        if let Some(field) = layer.fields.first() {
                            field.update(cx, |f, cx| f.set_placeholder(cadrega_i18n::t("shell.dialog.searchAgentsCanvasFilesActions"), cx));
                        }
                    }
                    (Content::Dialog(current), Some(Content::Dialog(new))) => {
                        current.title = new.title;
                        current.body = new.body;
                        current.action = new.action;
                        current.cancel = new.cancel;
                        current.busy_action = new.busy_action;
                        if let (Some(field), Some(label)) = (&mut current.field, new.field) {
                            field.label = label.label;
                        }
                    }
                    (Content::Form(current), Some(Content::Form(new))) => {
                        current.title = new.title;
                        for ((field, old), label) in layer.fields.iter().zip(&mut current.fields).zip(new.fields) {
                            old.label = label.label;
                            old.said = label.said;
                            old.placeholder = label.placeholder;
                            field.update(cx, |f, cx| f.set_placeholder(label.placeholder, cx));
                        }
                    }
                    _ => {}
                }
                cx.notify();
            });
        }
        let theme = (open.style_rev != style_rev).then(|| self.theme.clone());
        open.style_rev = style_rev;
        open.layer.update(cx, |layer, cx| layer.sync(theme.as_ref(), size, cx));
        if translated || open.chats_rev != chats_rev {
            open.chats_rev = chats_rev;
            let chats: &[Conversation] = self.model.as_ref().map_or(&[], |m| m.state.conversations.as_slice());
            open.layer.update(cx, |layer, cx| layer.set_chats(chats, now_ms(), cx));
        }
    }

    /// The native layer's window as the last frame decided it: those of the layers that closed
    /// off the screen at once; the window of the layer that shows opened over the shell's, and
    /// kept at its size.
    fn native_overlay_sync(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        for handle in std::mem::take(&mut self.native_overlay.closing) {
            crate::popover::withdraw(handle, cx);
        }
        let size = (self.frame.width, self.frame.height);
        let Some(open) = self.native_overlay.open.as_mut() else { return };
        let place = crate::popover::Place { at: (0., 0.), size, interactive: true, glass: None };
        if !open.windowed {
            open.windowed = true;
            open.size = size;
            let shown = open.layer.clone();
            open.handle = crate::popover::open(window, place, cx, move |_, _| shown);
            if let Some(handle) = open.handle {
                open.layer.update(cx, |layer, _| layer.picture_window = Some(handle));
                window::dress(handle, window, cx);
            }
        } else if let Some(handle) = open.handle
            && open.size != size
        {
            open.size = size;
            crate::popover::place(handle, window, place, cx);
            window::mask(handle, window, cx);
        }
    }

    /// What the layer `id` asks: only the layer that shows is heard (one closed a moment ago,
    /// its event on its way, changes nothing of the next).
    fn native_overlay_event(&mut self, id: u64, event: &LayerEvent, cx: &mut Context<Self>) {
        if self.native_overlay.open.as_ref().map(|open| open.id) != Some(id) || self.native_overlay().is_none() {
            return;
        }
        // A form's save is tried before it closes: refused, its words in the form, kept open.
        if let LayerEvent::Arrange(ops) = event
            && let Some(words) = self.later_refusal(ops)
        {
            if let Some(open) = &self.native_overlay.open {
                open.layer.update(cx, |layer, cx| layer.refused(words, cx));
            }
            return;
        }
        // Closed first, as the page does (`onClose(); item.run()`): what a row does is not a
        // press under a layer (sidebar/mod.rs `sidebar_event` lets no chat in under one).
        self.overlay = None;
        self.settle_keyboard();
        cx.notify();
        match event {
            LayerEvent::Run(run) => self.run_palette(run.clone(), cx),
            LayerEvent::Arrange(ops) => {
                for op in ops {
                    crate::sidebar::arrange(self, op.clone(), cx);
                }
            }
            LayerEvent::Close => {}
        }
    }

    /// The words of the first of `ops` the arrangement refuses as this window shows it
    /// (`cadrega_sidebar::op_refusal`, after what another Computer's window keeps: later.rs
    /// `keeping`), as the menu's refusals say them; none when all are taken.
    fn later_refusal(&self, ops: &[cadrega_sidebar::SidebarOp]) -> Option<&'static str> {
        let doc = &self.sidebar.replica.doc;
        let offered = crate::sidebar::later::offered();
        ops.iter()
            .flat_map(|op| crate::sidebar::later::keeping(op.clone(), doc, offered))
            .find_map(|op| cadrega_sidebar::op_refusal(doc, &op))
            .map(crate::sidebar::refusal_word)
    }

    /// What a row of ⌘K does, as OverlaySurface.tsx's `SearchLayer` asks it of the shell.
    pub(crate) fn run_palette(&mut self, run: palette::Run, cx: &mut Context<Self>) {
        use crate::sidebar::Event;
        use palette::Run;
        let tool = |shell: &mut Shell, kind: &str, tool: &str, cx: &mut Context<Shell>| {
            // On the panel of the chat in front: a chat of this Mac's or a draft only.
            let Some(owner) = shell.current.local() else { return };
            shell.apply(vec![json!({ "type": kind, "owner": owner, "tool": tool, "id": crate::header::new_id() })], cx);
        };
        match run {
            Run::Chat(id) => self.sidebar_event(Event::Select(id), cx),
            // ⌘N's own: a new chat from a chat without a project has none either (app.rs).
            Run::NewChat => {
                crate::app::press("cmd-n", cx);
            }
            Run::Imagine => self.sidebar_event(Event::Imagine, cx),
            Run::Artifacts => self.sidebar_event(Event::Artifacts, cx),
            Run::NewRecent => self.sidebar_event(Event::NewRecent, cx),
            Run::OpenFolder => self.sidebar_event(Event::AddProject, cx),
            Run::ShowTool(name) => tool(self, "tool.show", name, cx),
            Run::OpenTool(name) => tool(self, "tool.open", name, cx),
            Run::ToggleActivity => self.toggle_summary(cx),
            Run::ToggleSidebar => self.sidebar_event(Event::ToggleSidebar, cx),
            Run::ToggleWorkspace => {
                crate::app::press("shift-cmd-b", cx);
            }
            Run::Settings(section) => self.open_settings(Some(section.to_string()), cx),
        }
    }

    /// The window's own focus (keyboard.rs `Follow`), with the native layer first: while one
    /// shows, its field or its own focus has the window's, taken once and kept (what had it
    /// before the first is remembered through a layer that replaces another); when none shows
    /// any more, the keyboard follows its owner again, and a focus nothing else took goes back
    /// where it was (a native field the person was typing in).
    pub(crate) fn follow_keyboard(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.native_overlay().is_some()
            && let Some(open) = &self.native_overlay.open
        {
            let focus = open.layer.read(cx).focus_target(cx);
            if !focus.is_focused(window) {
                if self.native_overlay.took.is_none() {
                    self.native_overlay.took = Some(window.focused(cx));
                }
                window.focus(&focus);
            }
            self.native_overlay.last = open.layer.read(cx).focus_handles(cx);
            return;
        }
        let Some(previous) = self.native_overlay.took.take() else { return self.follow_keyboard_under(window, cx) };
        self.keyboard_follow.again();
        self.follow_keyboard_under(window, cx);
        if std::mem::take(&mut self.native_overlay.last).iter().any(|layer| layer.is_focused(window)) {
            window.focus(previous.as_ref().unwrap_or(&self.focus));
        }
    }

    /// The native layer's part of the shell's window (`Layer::sink`), over everything it draws.
    pub(crate) fn native_overlay_sink(&self, cx: &App) -> Option<AnyElement> {
        self.native_overlay()?;
        self.native_overlay.open.as_ref().map(|open| Layer::sink(&open.layer, cx))
    }
}

fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_secs_f64() * 1000.)
}
