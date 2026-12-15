//! The native timeline's own islands, drawn in the window instead of pages (docs/shell.md, «The
//! timeline: web islands»): a person's message edited in place (timeline/edit.rs) and the diff
//! card's hover preview (timeline/diffview.rs). Neither opens a page of the helper's any more:
//! `EditIsland.tsx` and `DiffIsland.tsx` stay the web build's (`pnpm dev:web`), and the shell's
//! window draws its own, in the style's materials and the theme in front.
//!
//! The list keeps what it kept for them (islands.rs `Edit` and `DiffPreview`: the editor's frame
//! pinned where the bubble was, the card and the row under the pointer, what closes the
//! preview); this module brings them to life each frame (`native_islands_frame`), reads what
//! they show from the core (`run.start`/`queue.add` for an edit sent, `review.summary` and
//! `review.patch` for a preview), and draws them (`native_edit_element`, under the composer as
//! the list's rows are; `native_diff_element`, over it as the web's portal was).
use super::Shell;
use crate::composer::editor::{ComposerEditor, EditorConstraints, EditorEvent, EditorStyle};
use crate::front::Front;
use crate::kit::Mode;
use crate::timeline::diffview::{self, Hover, Kind as Row, Line, Pointed, Token};
use crate::timeline::edit::{self, EditDraft, Status};
use crate::timeline::islands::edit_surface;
use crate::timeline::layout::Rect as TRect;
use crate::timeline::native::NativeTimeline;
use gpui::prelude::FluentBuilder;
use gpui::{
    AnyElement, AppContext, ClickEvent, Context, CursorStyle, Entity, FocusHandle, Focusable, FontWeight, HighlightStyle, Hsla, InteractiveElement, IntoElement,
    KeyDownEvent, MouseButton, ParentElement, ScrollWheelEvent, SharedString, StatefulInteractiveElement, Styled, StyledText, Subscription, Task, Window, div,
    px, rgb,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

/// A message edited in place: its editor (the composer's own field), what it opened with, and
/// where the list pins it this frame.
pub(crate) struct NativeEdit {
    pub chat: String,
    pub item: String,
    pub editor: Entity<ComposerEditor>,
    _events: Subscription,
    pub draft: EditDraft,
    pub sending: bool,
    pub error: Option<String>,
    frame: Option<TRect>,
    clip: Option<TRect>,
    width: f32,
    /// The height told the list, by generation of its width.
    told: Option<(u64, f32)>,
    /// Which opening of an editor this is, and which of its sends is under way: an answer is
    /// this editor's only for the opening and the send it was asked for (a slow answer to a
    /// send before Annulla, the editor opened again and typed in, does nothing to it).
    session: u64,
    attempt: u64,
}

/// A turn's review summary (`review.summary`): its key and its files.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Summary {
    Loading,
    Ready { key: String, files: Arc<Vec<FileInfo>> },
    Failed(String),
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct FileInfo {
    pub path: String,
    pub previous: Option<String>,
    pub binary: bool,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
}

/// A file's patch (`review.patch`), read into rows.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Patch {
    Loading,
    Ready { lines: Arc<Vec<Line>>, truncated: bool },
    Failed(String),
}

/// Most summaries and patches kept: past it the oldest reading is forgotten (all at once).
const KEPT: usize = 48;

/// A send of an edited message, as it was asked: its message, the editor's opening and which
/// of that editor's sends it is.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Sent {
    pub item: String,
    pub session: u64,
    pub attempt: u64,
}

impl Sent {
    /// Whether the answer to this send is the editor's now: the same message, the same opening,
    /// the latest send.
    fn is_of(&self, n: &NativeEdit) -> bool {
        n.item == self.item && n.session == self.session && n.attempt == self.attempt && n.sending
    }
}

/// The bottom corners' radius inside the diff preview's rim: its rows round there.
const INNER: f32 = diffview::RADIUS - diffview::BORDER;

#[derive(Default)]
pub(crate) struct NativeIslands {
    pub edit: Option<NativeEdit>,
    pub hover: Hover,
    /// The pointer is over the preview (its own hover: over it the list is not pointed at).
    pub over: bool,
    /// By chat, run and the card's revision.
    summaries: HashMap<(String, String, String), Summary>,
    /// By summary key and path.
    patches: HashMap<(String, String), Patch>,
    /// How far the preview's body is scrolled, and for which file.
    scroll: f32,
    scrolled: Option<(String, String)>,
    /// Where the preview shows, in the window, and whether this frame's list said so (a frame
    /// that did not step it, under Settings or the Panoramica, draws none).
    placed: Option<TRect>,
    fresh: bool,
    /// A frame asked for when the hover's next timer is due.
    wake: Option<(Instant, Task<()>)>,
    /// Editors opened so far: each opening is a new session.
    sessions: u64,
}

/// The parse of `review.summary`'s answer.
pub(crate) fn summary_of(v: &Value) -> Summary {
    let Some(key) = v.get("key").and_then(Value::as_str) else { return Summary::Failed(cadrega_i18n::t("shell.launcher.missingSummaryKey").into()) };
    let files = v
        .get("files")
        .and_then(Value::as_array)
        .map(|files| {
            files
                .iter()
                .filter_map(|f| {
                    Some(FileInfo {
                        path: f.get("path")?.as_str()?.to_string(),
                        previous: f.get("previousPath").and_then(Value::as_str).map(str::to_string),
                        binary: f.get("binary").and_then(Value::as_bool).unwrap_or(false),
                        additions: f.get("additions").and_then(Value::as_u64),
                        deletions: f.get("deletions").and_then(Value::as_u64),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Summary::Ready { key: key.to_string(), files: Arc::new(files) }
}

/// `review.patch`'s parameters for a file of a turn.
pub(crate) fn patch_request(chat: &str, run: &str, key: &str, file: &FileInfo) -> Value {
    let mut p = json!({ "scope": { "kind": "turn", "conversationId": chat, "runId": run }, "key": key, "path": file.path, "context": 3 });
    if let Some(previous) = &file.previous {
        p["previousPath"] = json!(previous);
    }
    p
}

/// The editor's field in the composer's type (18 px on 26), eight lines at most.
fn edit_style(theme: &crate::kit::Theme) -> EditorStyle {
    let mut s = crate::composer::render::editor_style(theme, edit::FIELD_SIZE, edit::LINE);
    s.max_lines = edit::MAX_LINES;
    s.max_height = px(edit::field_max());
    s
}

/// The colours a preview is drawn in: the work log's diff colours (Flat, Fumé, light and dark
/// as the list's cards have them: a changed row's ground, its number cell's stronger one, its
/// green or red) and the code's words in the theme's mode.
struct DiffInk {
    text: Hsla,
    muted: Hsla,
    rule: Hsla,
    number: Hsla,
    add_bg: Hsla,
    add_cell: Hsla,
    add_n: Hsla,
    del_bg: Hsla,
    del_cell: Hsla,
    del_n: Hsla,
    additions: Hsla,
    deletions: Hsla,
    keyword: Hsla,
    string: Hsla,
    comment: Hsla,
    number_lit: Hsla,
}

impl DiffInk {
    fn new(look: &crate::timeline::worklog::WorkLook, mode: Mode) -> Self {
        let dark = mode == Mode::Dark;
        let c = |d: u32, l: u32| -> Hsla { rgb(if dark { d } else { l }).into() };
        DiffInk {
            text: look.text,
            muted: look.muted,
            rule: look.diff_row,
            number: look.diff_n,
            add_bg: look.diff_add_bg,
            add_cell: look.diff_add,
            add_n: look.diff_add_n,
            del_bg: look.diff_del_bg,
            del_cell: look.diff_del,
            del_n: look.diff_del_n,
            additions: look.additions,
            deletions: look.deletions,
            keyword: c(0xff7b72, 0xcf222e),
            string: c(0xa5d6ff, 0x0a3069),
            comment: c(0x8b949e, 0x6e7781),
            number_lit: c(0x79c0ff, 0x0550ae),
        }
    }

    fn token(&self, t: Token) -> Hsla {
        match t {
            Token::Keyword => self.keyword,
            Token::String => self.string,
            Token::Comment => self.comment,
            Token::Number => self.number_lit,
        }
    }
}

impl Shell {
    /// Each frame with this Mac's timeline in front: the message edited in place and the diff
    /// preview brought up to date with what the list says. What shows is drawn apart.
    pub(super) fn native_islands_frame(&mut self, entity: &Entity<NativeTimeline>, window: &mut Window, cx: &mut Context<Self>) {
        self.native_edit_frame(entity, window, cx);
        self.native_diff_frame(entity, cx);
    }

    // ── A message edited in place ───────────────────────────────────────────────────────

    /// The editor while the list edits a message: made once (the message's draft in the
    /// composer's field, the keyboard given to it), told its width, its height told the list
    /// by generation of its width; gone once the edit is done, the keys where keyboard.rs says.
    fn native_edit_frame(&mut self, entity: &Entity<NativeTimeline>, window: &mut Window, cx: &mut Context<Self>) {
        let edit = entity.read(cx).edit.clone();
        let wanted = edit.as_ref().map(|e| (e.chat.as_str(), e.item.as_str()));
        if self.native_islands.edit.as_ref().is_some_and(|n| Some((n.chat.as_str(), n.item.as_str())) != wanted) {
            let old = self.native_islands.edit.take();
            let had_keys = old.as_ref().is_some_and(|o| o.editor.focus_handle(cx).is_focused(window));
            self.edit_island = None;
            self.settle_keyboard();
            self.keyboard_follow.again();
            if had_keys {
                window.focus(&self.focus);
            }
        }
        let Some(e) = edit else {
            self.edit_island = None;
            return;
        };
        if self.native_islands.edit.is_none() {
            let Some(draft) = entity.read(cx).edit_draft(&e.chat, &e.item) else { return };
            let style = edit_style(&self.theme);
            let constraints = EditorConstraints { width: px(edit::field_width(e.width.max(1.))), zoom: 1., max_height: px(edit::field_max()) };
            let editor = cx.new(|cx| ComposerEditor::new(SharedString::default(), style, constraints, window, cx));
            editor.update(cx, |ed, cx| ed.sync_external(&draft.text, 0, false, cx));
            let item = e.item.clone();
            let events = cx.subscribe_in(&editor, window, move |this: &mut Shell, _, event: &EditorEvent, _, cx| this.native_edit_event(&item, event, cx));
            // Opened by the person's own press: the keys are its, its caret at the text's end.
            window.focus(&editor.focus_handle(cx));
            self.native_islands.sessions += 1;
            let session = self.native_islands.sessions;
            self.native_islands.edit =
                Some(NativeEdit { chat: e.chat.clone(), item: e.item.clone(), editor, _events: events, draft, sending: false, error: None, frame: None, clip: None, width: 0., told: None, session, attempt: 0 });
            self.edit_island = Some(edit_surface(&e.item));
            self.keyboard_follow.again();
        }
        let style = edit_style(&self.theme);
        let Some(n) = self.native_islands.edit.as_mut() else { return };
        let constraints = EditorConstraints { width: px(edit::field_width(e.width.max(1.))), zoom: 1., max_height: px(edit::field_max()) };
        n.editor.update(cx, |ed, _| {
            ed.set_style(style);
            ed.set_constraints(constraints);
        });
        let field = f32::from(n.editor.read(cx).measured_height());
        let height = edit::told_height(field);
        (n.frame, n.clip, n.width) = (e.frame, e.clip, e.width);
        if n.told != Some((e.generation, height)) {
            n.told = Some((e.generation, height));
            entity.update(cx, |t, cx| {
                t.edit_size(e.generation, height);
                cx.notify();
            });
        }
        // Where it shows, for the list's own hit test (islands.rs `Edit::at`): its card.
        let shown = TRect { x: 0., y: 0., w: e.width, h: height };
        entity.update(cx, |t, _| {
            if let Some(te) = t.edit.as_mut().filter(|te| te.item == e.item) {
                te.shown = Some(shown);
            }
        });
    }

    /// A frame with no timeline of this Mac's live in front: the editor follows the list still
    /// (gone once its edit is, kept with what was typed while the list only waits), nothing of
    /// it nor of the preview is drawn.
    pub(super) fn native_islands_away(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.native_islands.fresh = false;
        if let Some(local) = self.native.clone() {
            self.native_edit_frame(&local, window, cx);
        }
    }

    /// The editor's keyboard while it is the window's: where the timeline would take it.
    pub(crate) fn native_edit_focus(&self, cx: &gpui::App) -> Option<FocusHandle> {
        self.native_islands.edit.as_ref().map(|n| n.editor.focus_handle(cx))
    }

    fn native_edit_event(&mut self, item: &str, event: &EditorEvent, cx: &mut Context<Self>) {
        if self.native_islands.edit.as_ref().map(|n| n.item.as_str()) != Some(item) {
            return;
        }
        match event {
            EditorEvent::Submit => self.native_edit_submit(cx),
            EditorEvent::Cancel => self.native_edit_closed(false, cx),
            EditorEvent::Changed { .. } | EditorEvent::Newline | EditorEvent::Undo | EditorEvent::Redo => {
                if let Some(n) = self.native_islands.edit.as_mut() {
                    n.error = None;
                }
                cx.notify();
            }
            _ => {}
        }
    }

    /// ↵, ⌘↵ or «Invia»: the text goes as a new message of the chat (timeline/edit.rs
    /// `submit_request`), the editor read-only while it goes; sent, the bubble again and the
    /// list follows the new turn; refused, the editor stays with what it said.
    pub(crate) fn native_edit_submit(&mut self, cx: &mut Context<Self>) {
        let Some(n) = self.native_islands.edit.as_ref() else { return };
        if n.sending {
            return;
        }
        let (chat, item) = (n.chat.clone(), n.item.clone());
        let text = n.editor.read(cx).text().to_string();
        let running = Front::here(&chat).is_some_and(|front| self.run_of(&front).is_some_and(|(_, activity)| !activity.rests()));
        let selection = if running {
            Front::here(&chat)
                .and_then(|front| self.composer_selection(&front))
                .or_else(|| self.model.as_ref()?.state.conversation(&chat).map(edit::selection_of))
        } else {
            None
        };
        let request = edit::submit_request(&chat, &n.draft, &text, running, selection, &crate::header::new_id());
        let call = request.as_ref().ok().and_then(|(method, params)| Some(self.native.as_ref()?.read(cx).core().or_else(|| Some(self.model.as_ref()?.client.clone()))?.call(method, params.clone())));
        let Some(n) = self.native_islands.edit.as_mut() else { return };
        match (request, call) {
            (Err(refused), _) => n.error = Some(refused.says().into()),
            (Ok(_), None) => n.error = Some(cadrega_i18n::t("shell.launcher.theCoreIsntResponding").into()),
            (Ok((method, _)), Some(call)) => {
                n.sending = true;
                n.error = None;
                n.attempt += 1;
                let sent = Sent { item: item.clone(), session: n.session, attempt: n.attempt };
                n.editor.update(cx, |ed, cx| ed.sync_external(&text, 1, true, cx));
                if crate::switches::island_log().is_some() {
                    eprintln!("island edit {item}: {method}");
                }
                cx.spawn(async move |this, cx| {
                    let result = call.await.map(|_| ()).map_err(|e| e.to_string());
                    let _ = this.update(cx, |s, cx| s.native_edit_sent(&sent, result, cx));
                })
                .detach();
            }
        }
        cx.notify();
    }

    /// The core's answer to a send: the editor's only if it is still the opening and the send
    /// it was asked for (`Sent`); any other is late and does nothing.
    pub(crate) fn native_edit_sent(&mut self, sent: &Sent, result: Result<(), String>, cx: &mut Context<Self>) {
        let Some(n) = self.native_islands.edit.as_mut().filter(|n| sent.is_of(n)) else { return };
        match result {
            Ok(()) => self.native_edit_closed(true, cx),
            Err(error) => {
                n.sending = false;
                n.error = Some(cadrega_i18n::tf("shell.launcher.notSent", &[("error", &(error).to_string())]));
                let text = n.editor.read(cx).text().to_string();
                n.editor.update(cx, |ed, cx| ed.sync_external(&text, 2, false, cx));
                cx.notify();
            }
        }
    }

    /// The editor where the list pins it: the turn's 12 px over an opaque strip (the activity
    /// scrolling above a pinned editor hides under it, `.user-turn.is-editing`), then the card
    /// in the composer's material with the field, what it says and its two buttons; clipped to
    /// the column under the timeline's top. It takes the pointer over itself.
    pub(super) fn native_edit_element(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let n = self.native_islands.edit.as_ref()?;
        let (frame, clip) = (n.frame?, n.clip?);
        if n.width <= 0. {
            return None;
        }
        let theme = &self.theme;
        let ink = &theme.composer;
        let field = f32::from(n.editor.read(cx).measured_height());
        let card_h = edit::card_height(field);
        let (said, status) = edit::status_line(&n.draft, n.sending, n.error.as_deref());
        let said_ink = match status {
            Status::Error => self.native.as_ref().and_then(|t| t.read(cx).look.as_ref().map(|l| l.danger)).unwrap_or(rgb(0xe5534b).into()),
            _ => theme.muted,
        };
        let ground = if theme.glass.translucent { theme.main } else { theme.bg };
        let mut card_surface = ink.card.clone();
        card_surface.radius = edit::RADIUS;
        // The focus on the card's own edge, round its corners as the composer's (render.rs):
        // its border in the focus colour, or one of a point where it has neither border nor rim.
        if n.editor.focus_handle(cx).is_focused(window) {
            match card_surface.border {
                Some((w, _)) => card_surface.border = Some((w, ink.card_focus)),
                None if card_surface.rim.is_none() => card_surface.border = Some((1., ink.card_focus)),
                None => {}
            }
        }
        let send_ready = !n.sending;
        let editor = n.editor.clone();
        let focus_editor = n.editor.clone();
        let cancel = div()
            .id("timeline-edit-cancel")
            .h(px(28.))
            .px(px(12.))
            .flex()
            .items_center()
            .rounded(px(14.))
            .text_size(px(13.))
            .text_color(theme.muted)
            .cursor(CursorStyle::PointingHand)
            .hover(|s| s.bg(theme.button_hover).text_color(theme.text))
            .child(cadrega_i18n::t("common.cancel"))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(|this, _: &ClickEvent, _, cx| this.native_edit_closed(false, cx)));
        let mut primary = ink.primary.clone();
        primary.radius = 14.;
        let send = crate::kit::elements::surface(&primary, theme.corners)
            .id("timeline-edit-send")
            .h(px(28.))
            .px(px(14.))
            .flex()
            .items_center()
            .text_size(px(13.))
            .font_weight(FontWeight::MEDIUM)
            .text_color(ink.primary_ink)
            .when(!send_ready, |d| d.opacity(0.5))
            .when(send_ready, |d| d.cursor(CursorStyle::PointingHand))
            .child(if n.sending { cadrega_i18n::t("shell.timeline.sending") } else { cadrega_i18n::t("shell.launcher.send") })
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(|this, _: &ClickEvent, _, cx| this.native_edit_submit(cx)));
        let bar = div()
            .mt(px(edit::GAP))
            .h(px(edit::BAR))
            .px(px(edit::PAD_X - 4.))
            .flex()
            .items_center()
            .justify_between()
            .gap(px(8.))
            .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_size(px(12.)).text_color(said_ink).child(said))
            .child(div().flex().items_center().gap(px(4.)).child(cancel).child(send));
        let card = crate::kit::elements::surface(&card_surface, theme.corners)
            .id("timeline-edit")
            .absolute()
            .left(px(frame.x - clip.x))
            .top(px(frame.y - clip.y + edit::TOP))
            .w(px(n.width))
            .h(px(card_h))
            // It takes the pointer over itself but the wheel: a wheel over the card scrolls the
            // conversation, unless its field scrolls (the field's own handler stops it then).
            .block_mouse_except_scroll()
            .cursor(CursorStyle::IBeam)
            .pt(px(edit::PAD_TOP))
            .pb(px(edit::PAD_BOTTOM))
            .child(div().px(px(edit::PAD_X)).child(editor))
            .child(bar)
            // ⌘↵ sends as ↵ does (the field's own ↵ is its Submit).
            .capture_key_down(cx.listener(|this, e: &KeyDownEvent, _, cx| {
                let k = &e.keystroke;
                if k.key == "enter" && k.modifiers.platform && !k.modifiers.shift && !k.modifiers.alt && !k.modifiers.control {
                    cx.stop_propagation();
                    this.native_edit_submit(cx);
                }
            }))
            // A press on the card off the field gives the field the keys; nothing under it hears it.
            .on_mouse_down(MouseButton::Left, move |_, window, cx| {
                window.focus(&focus_editor.focus_handle(cx));
                cx.stop_propagation();
            });
        let strip = div().absolute().left(px(frame.x - clip.x)).top(px(frame.y - clip.y)).w(px(n.width)).h(px(30f32.min(edit::TOP + card_h))).bg(ground);
        Some(
            div()
                .absolute()
                .left(px(clip.x))
                .top(px(clip.y))
                .w(px(clip.w))
                .h(px(clip.h))
                .overflow_hidden()
                .child(strip)
                .child(card)
                .into_any_element(),
        )
    }

    // ── The diff card's preview ─────────────────────────────────────────────────────────

    /// What the list says of the diff card this frame, through the hover's timing: the preview
    /// opened, followed or closed, the summary and patches it wants read, its place (told the
    /// list, which closes it when its card moves), and a frame asked for when a timer is due.
    fn native_diff_frame(&mut self, entity: &Entity<NativeTimeline>, cx: &mut Context<Self>) {
        let page = self.column.areas.iter().find(|a| a.conversation == self.current).map(|a| TRect { x: a.column.x, y: a.clip.y, w: a.column.w, h: (a.column.y + a.column.h - a.clip.y).max(1.) });
        let Some(chat) = self.current.here_chat().map(str::to_string) else {
            self.native_islands.placed = None;
            return;
        };
        self.native_islands.fresh = true;
        let now = cx.background_executor().now();
        let over = self.native_islands.over;
        let hover = &mut self.native_islands.hover;
        let (step, card) = entity.update(cx, |t, _| {
            t.diff.page = page;
            let d = &t.diff;
            let ours = d.chat == chat;
            let p = Pointed {
                chat: &chat,
                run: d.run.as_deref(),
                card: d.card.as_ref().filter(|_| ours).map(|c| c.1),
                row: d.row.as_ref().filter(|_| ours).map(|(path, r)| (path.as_str(), *r)),
                moves: d.moves,
                dismiss: d.dismiss,
                escape: d.escape,
                over,
            };
            (hover.step(now, &p), d.card.clone().filter(|_| ours))
        });
        // The pointer onto a card reads its files (the web's `prefetchCard`, the summary only).
        if let Some((run, _)) = &card {
            self.native_summary(entity, &chat, run, cx);
        }
        let run = self.native_islands.hover.target.as_ref().map(|t| t.run.clone()).or_else(|| card.map(|c| c.0));
        if let Some(run) = run {
            for path in &step.wanted {
                self.native_patch(entity, &chat, &run, path, cx);
            }
        }
        // Where it shows: the body as tall as its rows (one while they are read).
        let placed = self.native_islands.hover.target.clone().zip(page).map(|(t, page)| {
            let rows = self.native_target_patch(entity, &chat, &t.run, &t.path, cx).and_then(|p| match p {
                Patch::Ready { lines, .. } => Some(lines.len()),
                _ => None,
            });
            diffview::place(t.card, t.row, diffview::body_height(rows.unwrap_or(1)), page).0
        });
        if self.native_islands.placed != placed {
            self.native_islands.placed = placed;
            cx.notify();
        }
        let target = self.native_islands.hover.target.as_ref().map(|t| (t.run.clone(), t.path.clone()));
        if self.native_islands.scrolled != target {
            self.native_islands.scrolled = target;
            self.native_islands.scroll = 0.;
        }
        let shown = placed.zip(page).map(|(r, p)| TRect { x: r.x - p.x, y: r.y - p.y, w: r.w, h: r.h });
        entity.update(cx, |t, _| t.diff.shown = shown);
        if shown.is_none() {
            self.native_islands.over = false;
        }
        if let Some(next) = step.next {
            self.native_wake(next, cx);
        }
        if step.changed {
            cx.notify();
        }
    }

    /// A frame when the hover's next timer is due (none sooner is already asked for).
    fn native_wake(&mut self, at: Instant, cx: &mut Context<Self>) {
        let now = cx.background_executor().now();
        if self.native_islands.wake.as_ref().is_some_and(|(w, _)| *w <= at && *w > now) {
            return;
        }
        let delay = at.saturating_duration_since(now);
        let task = cx.spawn(async move |this, cx| {
            cx.background_executor().timer(delay).await;
            let _ = this.update(cx, |s, cx| {
                s.native_islands.wake = None;
                cx.notify();
            });
        });
        self.native_islands.wake = Some((at, task));
    }

    /// A turn's files, for its card's revision, read once: the list's own reading when it has
    /// one (a finished turn's), else asked for here (a turn still running).
    fn native_summary(&mut self, entity: &Entity<NativeTimeline>, chat: &str, run: &str, cx: &mut Context<Self>) -> Option<Summary> {
        let revision = entity.read(cx).diff_summary(chat, run).0.unwrap_or_default();
        let key = (chat.to_string(), run.to_string(), revision);
        if let Some(s) = self.native_islands.summaries.get(&key) {
            return Some(s.clone());
        }
        if self.native_islands.summaries.len() >= KEPT {
            self.native_islands.summaries.clear();
        }
        if let Some(read) = entity.read(cx).diff_summary(chat, run).1.map(summary_of).filter(|s| matches!(s, Summary::Ready { .. })) {
            self.native_islands.summaries.insert(key, read.clone());
            return Some(read);
        }
        let client = entity.read(cx).core().or_else(|| Some(self.model.as_ref()?.client.clone()))?;
        self.native_islands.summaries.insert(key.clone(), Summary::Loading);
        let call = client.call("review.summary", json!({ "scope": { "kind": "turn", "conversationId": chat, "runId": run } }));
        let entity = entity.clone();
        cx.spawn(async move |this, cx| {
            let answer = call.await;
            let _ = this.update(cx, |s, cx| {
                let summary = match answer {
                    Ok(v) => summary_of(&v),
                    Err(e) => Summary::Failed(e.to_string()),
                };
                s.native_islands.summaries.insert(key.clone(), summary);
                // The file the preview shows, asked for while its summary was read.
                if let Some(t) = s.native_islands.hover.target.clone().filter(|t| t.run == key.1) {
                    s.native_patch(&entity, &key.0, &t.run, &t.path, cx);
                }
                cx.notify();
            });
        })
        .detach();
        Some(Summary::Loading)
    }

    /// A file's patch, read once its summary is (binary files have none).
    fn native_patch(&mut self, entity: &Entity<NativeTimeline>, chat: &str, run: &str, path: &str, cx: &mut Context<Self>) {
        let Some(Summary::Ready { key, files }) = self.native_summary(entity, chat, run, cx) else { return };
        let Some(file) = files.iter().find(|f| f.path == path) else { return };
        let id = (key.clone(), path.to_string());
        if file.binary || self.native_islands.patches.contains_key(&id) {
            return;
        }
        let Some(client) = entity.read(cx).core().or_else(|| Some(self.model.as_ref()?.client.clone())) else { return };
        if self.native_islands.patches.len() >= KEPT {
            self.native_islands.patches.clear();
        }
        self.native_islands.patches.insert(id.clone(), Patch::Loading);
        let call = client.call("review.patch", patch_request(chat, run, &key, file));
        let lang = diffview::lang_of(path);
        cx.spawn(async move |this, cx| {
            let answer = call.await;
            let patch = match answer {
                Ok(v) => {
                    let text = v.get("text").and_then(Value::as_str).unwrap_or("");
                    let lines = cx.background_executor().spawn({
                        let text = text.to_string();
                        async move { diffview::parse(&text, lang) }
                    });
                    Patch::Ready { lines: Arc::new(lines.await), truncated: v.get("truncated").and_then(Value::as_bool).unwrap_or(false) }
                }
                Err(e) => Patch::Failed(e.to_string()),
            };
            let _ = this.update(cx, |s, cx| {
                s.native_islands.patches.insert(id, patch);
                cx.notify();
            });
        })
        .detach();
    }

    /// The patch of the file the preview shows, as read so far (none while its summary is read
    /// or for a binary file).
    fn native_target_patch(&mut self, entity: &Entity<NativeTimeline>, chat: &str, run: &str, path: &str, cx: &mut Context<Self>) -> Option<Patch> {
        let Some(Summary::Ready { key, .. }) = self.native_summary(entity, chat, run, cx) else { return None };
        self.native_islands.patches.get(&(key, path.to_string())).cloned()
    }

    /// The preview where it shows, over the composer as the web's portal was: a sheet with the
    /// file's path and counts, then its rows (numbers each side, the change's bar and ground, the
    /// code's words coloured), scrolling inside it. It takes the pointer over itself; the pointer
    /// in it keeps it open.
    pub(crate) fn native_diff_element(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !std::mem::take(&mut self.native_islands.fresh) {
            return None;
        }
        let placed = self.native_islands.placed?;
        let target = self.native_islands.hover.target.clone()?;
        let entity = self.native.clone()?;
        let chat = self.current.here_chat()?.to_string();
        let ink = DiffInk::new(entity.read(cx).look.as_ref()?, self.theme.mode);
        let summary = self.native_summary(&entity, &chat, &target.run, cx);
        let file = match &summary {
            Some(Summary::Ready { files, .. }) => files.iter().find(|f| f.path == target.path).cloned(),
            _ => None,
        };
        let patch = self.native_target_patch(&entity, &chat, &target.run, &target.path, cx);
        let body_h = (placed.h - diffview::chrome()).max(diffview::LINE);
        let theme = &self.theme;
        let mut sheet = theme.hover_card.clone();
        sheet.radius = diffview::RADIUS;
        let (folder, name) = diffview::split_path(&target.path);
        let counts = file.as_ref().map(|f| (f.additions, f.deletions));
        // Solid under what it says: the timeline and the composer never show through it.
        let (header_ground, body_ground) = preview_grounds(&sheet.fill, theme.bg);
        let header = div()
            .h(px(diffview::HEADER))
            .bg(header_ground)
            .px(px(12.))
            .flex()
            .items_center()
            .gap(px(8.))
            .text_size(px(12.5))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .child(div().flex_shrink().min_w_0().overflow_hidden().text_ellipsis().text_color(ink.muted).child(folder.to_string()))
                    .child(div().flex_none().text_color(ink.text).font_weight(FontWeight::MEDIUM).child(name.to_string())),
            )
            .children(counts.and_then(|(a, _)| a).map(|a| div().flex_none().text_color(ink.additions).child(format!("+{a}"))))
            .children(counts.and_then(|(_, d)| d).map(|d| div().flex_none().text_color(ink.deletions).child(format!("−{d}"))));
        let rule = div().h(px(diffview::RULE)).bg(ink.rule);
        let body = match (&summary, &file, &patch) {
            (Some(Summary::Failed(e)), _, _) | (_, _, Some(Patch::Failed(e))) => message_body(&cadrega_i18n::tf("shell.launcher.previewUnavailable", &[("e", &(e).to_string())]), &ink),
            (_, Some(f), _) if f.binary => message_body(cadrega_i18n::t("shell.launcher.binaryFileNoPreviewAvailable"), &ink),
            (_, _, Some(Patch::Ready { lines, truncated })) => {
                let scroll = diffview::clamp_scroll(self.native_islands.scroll, lines.len(), body_h);
                self.native_islands.scroll = scroll;
                code_body(lines, scroll, body_h, *truncated, &ink)
            }
            _ => message_body("…", &ink),
        };
        let lines = match &patch {
            Some(Patch::Ready { lines, .. }) => lines.len(),
            _ => 0,
        };
        Some(
            crate::kit::elements::surface(&sheet, theme.corners)
                .id("timeline-diff-preview")
                .absolute()
                .left(px(placed.x))
                .top(px(placed.y))
                .w(px(placed.w))
                .h(px(placed.h))
                .occlude()
                .overflow_hidden()
                .flex()
                .flex_col()
                // Inside the rim: what it shows never paints over it.
                .p(px(diffview::BORDER))
                .child(header)
                .child(rule)
                .child(div().relative().w_full().h(px(body_h)).overflow_hidden().bg(body_ground).rounded_b(px(INNER)).child(body))
                .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                    this.native_islands.over = *hovered;
                    cx.notify();
                }))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_scroll_wheel(cx.listener(move |this, e: &ScrollWheelEvent, _, cx| {
                    let dy = -f32::from(e.delta.pixel_delta(px(diffview::LINE)).y);
                    let next = diffview::clamp_scroll(this.native_islands.scroll + dy, lines, body_h);
                    cx.stop_propagation();
                    if next != this.native_islands.scroll {
                        this.native_islands.scroll = next;
                        cx.notify();
                    }
                }))
                .into_any_element(),
        )
    }
}

/// A line of what the preview has instead of rows (read, refused, binary).
fn message_body(text: &str, ink: &DiffInk) -> AnyElement {
    div().px(px(12.)).py(px(8.)).text_size(px(12.5)).text_color(ink.muted).child(text.to_string()).into_any_element()
}

/// The preview's grounds, opaque: its header in the sheet's own colour, its rows on the
/// window's ground (a glass sheet would let the timeline's text through).
fn preview_grounds(fill: &crate::kit::css::Paint, bg: Hsla) -> (Hsla, Hsla) {
    let mut header = fill.solid();
    header.a = 1.;
    let mut body = bg;
    body.a = 1.;
    (header, body)
}

/// A row's place in the body: where it is cut at the body's foot, whether it reaches into the
/// rounded bottom corners (then it rounds there), and how much of it its tinted cells keep,
/// above the corners' curve (they would show square past it).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct RowFit {
    pub h: f32,
    pub corner: bool,
    pub tint: f32,
}

pub(crate) fn row_fit(y: f32, body_h: f32) -> RowFit {
    let h = diffview::LINE.min(body_h - y).max(0.);
    let curve = body_h - INNER;
    let corner = y + h > curve + 0.01;
    let tint = if corner { (curve - y).clamp(0., diffview::LINE) } else { h };
    RowFit { h, corner, tint }
}

/// The rows in view, each where its place in the text is less the scroll.
fn code_body(lines: &[Line], scroll: f32, body_h: f32, truncated: bool, ink: &DiffInk) -> AnyElement {
    let range = diffview::visible(scroll, lines.len(), body_h);
    let mut body = div().relative().size_full().font_family("Menlo").text_size(px(diffview::CODE_SIZE)).line_height(px(diffview::LINE));
    for i in range {
        let y = i as f32 * diffview::LINE - scroll;
        body = body.child(code_row(&lines[i], y, row_fit(y, body_h), ink));
    }
    if truncated && (lines.len() as f32 * diffview::LINE - scroll) < body_h {
        let y = lines.len() as f32 * diffview::LINE - scroll;
        body = body.child(div().absolute().left_0().right_0().top(px(y)).h(px(diffview::LINE)).px(px(12.)).text_color(ink.muted).child(cadrega_i18n::t("shell.launcher.patchTruncatedSeeReviewFor")));
    }
    body.into_any_element()
}

fn code_row(line: &Line, y: f32, fit: RowFit, ink: &DiffInk) -> AnyElement {
    let row = div()
        .absolute()
        .left_0()
        .right_0()
        .top(px(y))
        .h(px(fit.h))
        .flex()
        .items_center()
        .whitespace_nowrap()
        .when(fit.corner, |d| d.rounded_b(px(INNER)));
    if line.kind == Row::Hunk {
        return row.bg(ink.rule.opacity(0.35)).px(px(12.)).text_color(ink.muted).overflow_hidden().child(line.text.clone()).into_any_element();
    }
    // A tint kept above the corners' curve, at the top of its cell.
    let tint = move |color: Hsla| div().absolute().left_0().right_0().top_0().h(px(fit.tint)).bg(color);
    let (ground, cell, bar, number, sign) = match line.kind {
        Row::Added => (Some(ink.add_bg), Some(ink.add_cell), Some(ink.add_n), ink.add_n, "+"),
        Row::Removed => (Some(ink.del_bg), Some(ink.del_cell), Some(ink.del_n), ink.del_n, "−"),
        _ => (None, None, None, ink.number, " "),
    };
    let number_cell = |n: Option<u32>| {
        div()
            .relative()
            .flex_none()
            .w(px(diffview::NUMBER_W))
            .h_full()
            .pr(px(8.))
            .flex()
            .items_center()
            .justify_end()
            .text_color(number)
            .when_some(cell, |d, c| d.child(tint(c.opacity(0.35))))
            .child(div().relative().child(n.map(|n| n.to_string()).unwrap_or_default()))
    };
    let text: SharedString = if line.text.is_empty() { " ".into() } else { line.text.clone().into() };
    let words = (line.kind != Row::Note).then(|| line.tokens.iter().map(|(r, t)| (r.clone(), HighlightStyle { color: Some(ink.token(*t)), ..Default::default() })).collect::<Vec<_>>());
    let code = match words.filter(|w| !w.is_empty() && !line.text.is_empty()) {
        Some(words) => StyledText::new(text).with_highlights(words).into_any_element(),
        None => StyledText::new(text).into_any_element(),
    };
    let sign_ink = match line.kind {
        Row::Added => ink.add_n,
        Row::Removed => ink.del_n,
        _ => ink.muted,
    };
    let text_ink = if line.kind == Row::Note { ink.muted } else { ink.text };
    row.when_some(ground, |d, g| d.bg(g))
        .child(div().relative().flex_none().w(px(diffview::BAR_W)).h_full().when_some(bar, |d, b| d.child(tint(b))))
        .child(number_cell(line.old))
        .child(number_cell(line.new))
        .child(div().flex_none().w(px(diffview::SIGN_W)).pl(px(4.)).text_color(sign_ink).child(sign))
        .child(div().flex_1().min_w_0().overflow_hidden().text_color(text_ink).child(code))
        .into_any_element()
}

#[cfg(test)]
mod timeline_tests {
    use super::*;
    use crate::timeline::feed::Feed;
    use gpui::{Render, TestAppContext, VisualTestContext};
    use std::io::Read;
    use std::time::Duration;

    #[test]
    fn timeline_summary_reads_its_key_and_files() {
        let v = json!({ "key": "k1", "files": [
            { "path": "a.rs", "kind": "modify", "binary": false, "additions": 3, "deletions": 1 },
            { "path": "img.png", "kind": "create", "binary": true, "additions": null, "deletions": null },
            { "path": "new.rs", "previousPath": "old.rs", "kind": "rename", "binary": false, "additions": 0, "deletions": 0 },
            { "kind": "modify" }
        ]});
        let Summary::Ready { key, files } = summary_of(&v) else { panic!("not read") };
        assert_eq!(key, "k1");
        assert_eq!(files.len(), 3);
        assert_eq!((files[0].additions, files[0].deletions, files[0].binary), (Some(3), Some(1), false));
        assert!(files[1].binary && files[1].additions.is_none());
        assert_eq!(files[2].previous.as_deref(), Some("old.rs"));
        assert!(matches!(summary_of(&json!({ "files": [] })), Summary::Failed(_)));
    }

    #[test]
    fn timeline_patch_is_asked_for_the_turn_its_summary_and_the_file_with_its_old_name() {
        let file = FileInfo { path: "new.rs".into(), previous: Some("old.rs".into()), binary: false, additions: None, deletions: None };
        let p = patch_request("c", "r", "k1", &file);
        assert_eq!(p, json!({ "scope": { "kind": "turn", "conversationId": "c", "runId": "r" }, "key": "k1", "path": "new.rs", "previousPath": "old.rs", "context": 3 }));
        let plain = FileInfo { previous: None, ..file };
        assert!(patch_request("c", "r", "k1", &plain).get("previousPath").is_none());
    }

    const CHAT: &str = "30000000-0000-4000-8000-000000000001";
    const ITEM: &str = "30000000-0000-4000-8000-0000000000aa";

    /// The window as the shell's frame has it for these islands: the timeline's islands stepped,
    /// the editor under, the preview over, the keyboard followed.
    struct Scene {
        shell: Entity<Shell>,
        timeline: Entity<NativeTimeline>,
    }
    impl Render for Scene {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let timeline = self.timeline.clone();
            self.shell.update(cx, |s, cx| {
                s.native_islands_frame(&timeline, window, cx);
                let edit = s.native_edit_element(window, cx);
                let diff = s.native_diff_element(cx);
                s.settle_keyboard();
                s.follow_keyboard(window, cx);
                div().size_full().relative().children(edit).children(diff)
            })
        }
    }

    fn rect(x: f32, y: f32, w: f32, h: f32) -> TRect {
        TRect { x, y, w, h }
    }

    /// A shell with this Mac's chat in front, its timeline reading it with a person's message.
    fn world(cx: &mut TestAppContext, text: &str) -> (Entity<Shell>, Entity<NativeTimeline>, std::os::unix::net::UnixStream) {
        cx.update(|cx| {
            crate::app::init_test(cx);
            cx.bind_keys(crate::composer::editor::bindings());
        });
        let (helper, wire) = crate::helper::Helper::piped();
        wire.set_nonblocking(true).unwrap();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        let timeline = cx.new(NativeTimeline::new);
        let text = text.to_string();
        timeline.update(cx, |t, _| {
            let mut feed = Feed::new(CHAT, "reader");
            feed.select();
            let item: cadrega_core_client::Item = serde_json::from_value(json!({
                "id": ITEM, "conversationId": CHAT, "runId": "r0", "kind": "user", "status": "completed", "text": text,
                "attachments": [{ "id": "40000000-0000-4000-8000-000000000001", "name": "a.png", "size": 1, "type": "image/png" }],
            }))
            .unwrap();
            feed.timeline.items.insert(ITEM.into(), item);
            t.feed = Some(feed);
        });
        shell.update(cx, |s, _| {
            s.current = Front::here(CHAT).unwrap();
            s.native = Some(timeline.clone());
        });
        (shell, timeline, wire)
    }

    /// The window drawn again, as the shell's own frame would be after a change.
    fn redraw(vcx: &mut VisualTestContext, scene: &Entity<Scene>) {
        vcx.update(|_, cx| scene.update(cx, |_, cx| cx.notify()));
        vcx.run_until_parked();
    }

    /// What the helper was told since last asked: no page may be opened for these islands.
    fn told(wire: &mut std::os::unix::net::UnixStream) -> String {
        let mut said = String::new();
        let _ = wire.read_to_string(&mut said);
        said
    }

    #[test]
    fn timeline_edit_opens_natively_with_the_keys_and_no_page() {
        let mut cx = TestAppContext::single();
        let (shell, timeline, mut wire) = world(&mut cx, "uno\ndue");
        timeline.update(&mut cx, |t, _| {
            t.edit_open(CHAT, ITEM);
            let e = t.edit.as_mut().unwrap();
            e.width(560., 760.);
            e.frame = Some(rect(100., 300., 560., 120.));
            e.clip = Some(rect(100., 60., 560., 700.));
        });
        let (scene, vcx) = cx.add_window_view(|_, cx| {
            cx.observe(&shell, |_, _, cx| cx.notify()).detach();
            Scene { shell: shell.clone(), timeline: timeline.clone() }
        });
        redraw(vcx, &scene);
        vcx.update(|window, cx| {
            let s = shell.read(cx);
            let n = s.native_islands.edit.as_ref().expect("the editor is made");
            assert_eq!(n.editor.read(cx).text(), "uno\ndue");
            assert_eq!(n.draft.attachments.len(), 1);
            assert!(n.editor.focus_handle(cx).is_focused(window), "the editor has the keys");
            assert_eq!(s.edit_island.as_deref(), Some(format!("island:edit:{ITEM}").as_str()));
            assert!(!s.surfaces.has(&format!("island:edit:{ITEM}")));
            // The list keeps the editor's height: the turn's 12 px and a card round two lines.
            let e = timeline.read(cx).edit.clone().unwrap();
            assert_eq!(e.height, Some(edit::told_height(2. * edit::LINE)));
            assert!(e.at(150., 320.), "the list's hit test finds the editor");
        });
        let said = told(&mut wire);
        assert!(!said.contains("\"edit\"") && !said.contains("island:edit"), "no editor page: {said}");
        // ⌘↵ sends as ↵ does: an empty message is refused, said in the card, nothing sent.
        vcx.update(|_, cx| {
            shell.update(cx, |s, cx| {
                let n = s.native_islands.edit.as_ref().unwrap();
                n.editor.update(cx, |ed, cx| ed.sync_external("  ", 9, false, cx));
                s.native_islands.edit.as_mut().unwrap().draft.attachments.clear();
            })
        });
        vcx.simulate_keystrokes("cmd-enter");
        vcx.update(|_, cx| {
            let n = shell.read(cx).native_islands.edit.as_ref().unwrap().error.clone();
            assert_eq!(n.as_deref(), Some(edit::Refused::Empty.says()));
            assert!(!shell.read(cx).native_islands.edit.as_ref().unwrap().sending);
        });
        // Esc closes it as it was: the bubble again, the editor gone, the keys free.
        vcx.simulate_keystrokes("escape");
        redraw(vcx, &scene);
        vcx.update(|_, cx| {
            assert!(timeline.read(cx).edit.is_none());
            let s = shell.read(cx);
            assert!(s.native_islands.edit.is_none());
            assert!(s.edit_island.is_none());
        });
        cx.quit();
    }

    fn open_edit(timeline: &mut NativeTimeline) {
        timeline.edit_open(CHAT, ITEM);
        let e = timeline.edit.as_mut().unwrap();
        e.width(560., 760.);
        e.frame = Some(rect(100., 300., 560., 120.));
        e.clip = Some(rect(100., 60., 560., 700.));
    }

    /// A send under way, as `native_edit_submit` leaves the editor while the core answers.
    fn sending(s: &mut Shell) -> Sent {
        let n = s.native_islands.edit.as_mut().unwrap();
        n.sending = true;
        n.attempt += 1;
        Sent { item: n.item.clone(), session: n.session, attempt: n.attempt }
    }

    #[test]
    fn timeline_edit_ignores_a_late_answer_to_a_send_before_it_was_opened_again() {
        let mut cx = TestAppContext::single();
        let (shell, timeline, _wire) = world(&mut cx, "uno");
        timeline.update(&mut cx, |t, _| open_edit(t));
        let (scene, vcx) = cx.add_window_view(|_, cx| {
            cx.observe(&shell, |_, _, cx| cx.notify()).detach();
            Scene { shell: shell.clone(), timeline: timeline.clone() }
        });
        redraw(vcx, &scene);
        let first = vcx.update(|_, cx| shell.update(cx, |s, _| sending(s)));
        // Annulla while it goes; then the message edited again, something else typed.
        vcx.update(|_, cx| shell.update(cx, |s, cx| s.native_edit_closed(false, cx)));
        redraw(vcx, &scene);
        vcx.update(|_, cx| assert!(shell.read(cx).native_islands.edit.is_none()));
        vcx.update(|_, cx| timeline.update(cx, |t, _| open_edit(t)));
        redraw(vcx, &scene);
        vcx.update(|_, cx| {
            shell.update(cx, |s, cx| {
                let n = s.native_islands.edit.as_ref().expect("opened again");
                assert_ne!(n.session, first.session, "a new opening");
                n.editor.update(cx, |ed, cx| ed.sync_external("altro testo", 7, false, cx));
            })
        });
        // The first send's slow answer, refused or accepted: nothing to the editor open now.
        vcx.update(|_, cx| shell.update(cx, |s, cx| s.native_edit_sent(&first, Err("timeout".into()), cx)));
        vcx.update(|_, cx| shell.update(cx, |s, cx| s.native_edit_sent(&first, Ok(()), cx)));
        redraw(vcx, &scene);
        vcx.update(|_, cx| {
            let s = shell.read(cx);
            let n = s.native_islands.edit.as_ref().expect("still open");
            assert_eq!((n.error.as_deref(), n.sending, n.editor.read(cx).text().to_string()), (None, false, "altro testo".to_string()));
            assert!(timeline.read(cx).edit.is_some(), "not closed by another send's answer");
        });
        // Its own sends: only the latest one's answer counts.
        let one = vcx.update(|_, cx| shell.update(cx, |s, _| sending(s)));
        let two = vcx.update(|_, cx| shell.update(cx, |s, _| sending(s)));
        vcx.update(|_, cx| shell.update(cx, |s, cx| s.native_edit_sent(&one, Err("old".into()), cx)));
        vcx.update(|_, cx| assert!(shell.read(cx).native_islands.edit.as_ref().unwrap().error.is_none()));
        vcx.update(|_, cx| shell.update(cx, |s, cx| s.native_edit_sent(&two, Err("rifiutato".into()), cx)));
        vcx.update(|_, cx| {
            let n = shell.read(cx).native_islands.edit.as_ref().unwrap().error.clone();
            assert_eq!(n.as_deref(), Some("Non inviato: rifiutato"));
        });
        cx.quit();
    }

    /// The window with a listener round the islands for the wheel, as the timeline under them.
    struct Wheel {
        scene: Entity<Scene>,
        heard: std::rc::Rc<std::cell::Cell<usize>>,
    }
    impl Render for Wheel {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let heard = self.heard.clone();
            div().id("under").size_full().on_scroll_wheel(move |_: &ScrollWheelEvent, _, _| heard.set(heard.get() + 1)).child(self.scene.clone())
        }
    }

    #[test]
    fn timeline_edit_card_lets_the_wheel_scroll_the_conversation() {
        let mut cx = TestAppContext::single();
        let (shell, timeline, _wire) = world(&mut cx, "uno");
        timeline.update(&mut cx, |t, _| open_edit(t));
        let heard = std::rc::Rc::new(std::cell::Cell::new(0));
        let (wheel, vcx) = cx.add_window_view(|_, cx| {
            let scene = cx.new(|_| Scene { shell: shell.clone(), timeline: timeline.clone() });
            cx.observe(&shell, |_, _, cx| cx.notify()).detach();
            Wheel { scene, heard: heard.clone() }
        });
        for _ in 0..2 {
            vcx.update(|_, cx| wheel.update(cx, |w, cx| w.scene.update(cx, |_, cx| cx.notify())));
            vcx.run_until_parked();
        }
        vcx.update(|_, cx| assert!(shell.read(cx).native_islands.edit.is_some()));
        // Over the card, off its field and on it: a one-line field does not scroll, the list does.
        for y in [300. + edit::TOP + 4., 300. + edit::TOP + edit::PAD_TOP + 8.] {
            let before = heard.get();
            vcx.simulate_event(ScrollWheelEvent {
                position: gpui::point(px(300.), px(y)),
                delta: gpui::ScrollDelta::Pixels(gpui::point(px(0.), px(-40.))),
                modifiers: Default::default(),
                touch_phase: gpui::TouchPhase::Moved,
            });
            vcx.run_until_parked();
            assert_eq!(heard.get(), before + 1, "the wheel at {y} reaches what is under the card");
        }
        cx.quit();
    }

    #[test]
    fn timeline_diff_rows_stay_inside_the_preview_rim() {
        let body = 100.;
        // Above the corners: whole, square, tinted whole.
        assert_eq!(row_fit(0., body), RowFit { h: diffview::LINE, corner: false, tint: diffview::LINE });
        assert_eq!(row_fit(body - INNER - diffview::LINE, body), RowFit { h: diffview::LINE, corner: false, tint: diffview::LINE });
        // Into the corners' curve: rounded there, its tints stopping where the curve starts.
        assert_eq!(row_fit(80., body), RowFit { h: 20., corner: true, tint: body - INNER - 80. });
        // Cut at the body's foot; within the curve no tint at all.
        assert_eq!(row_fit(95., body), RowFit { h: 5., corner: true, tint: 0. });
        assert_eq!(row_fit(120., body).h, 0.);
        // What the sheet says is opaque, glass or not.
        let glass = crate::kit::css::Paint::Solid(gpui::hsla(0., 0., 0.16, 0.6));
        let (header, ground) = preview_grounds(&glass, gpui::hsla(0., 0., 0.1, 0.4));
        assert_eq!((header.a, ground.a, header.l), (1., 1., 0.16));
        // The body is the card less its rim, header and rule: the rim's point each side.
        assert_eq!(diffview::chrome(), 2. * diffview::BORDER + diffview::HEADER + diffview::RULE);
    }

    #[test]
    fn timeline_diff_preview_opens_natively_after_its_hover_intent() {
        let mut cx = TestAppContext::single();
        let (shell, timeline, mut wire) = world(&mut cx, "x");
        let card = rect(120., 400., 520., 160.);
        let row = rect(120., 450., 520., 28.);
        let patch = "@@ -1,2 +1,3 @@\n fn a() {}\n-let b = 1;\n+let b = 2;\n+let c = 3;\n";
        shell.update(&mut cx, |s, _| {
            let page = crate::motion::Rect { x: 100., y: 60., w: 560., h: 800. };
            s.column.areas.push(crate::column::Area {
                picture_only: false, conversation: Front::here(CHAT).unwrap(), column: page, timeline: page, clip: page, opacity: 1., radius: 0., ground: true, under: None,
                shift: 0., narrow: 0., scale: 1., home_column: page, home_timeline: page, underlap: 0., footer_under: 0.,
            });
            let files = Arc::new(vec![FileInfo { path: "src/a.rs".into(), previous: None, binary: false, additions: Some(2), deletions: Some(1) }]);
            s.native_islands.summaries.insert((CHAT.into(), "r1".into(), String::new()), Summary::Ready { key: "k".into(), files });
            s.native_islands.patches.insert(("k".into(), "src/a.rs".into()), Patch::Ready { lines: Arc::new(diffview::parse(patch, diffview::Lang::Rust)), truncated: false });
        });
        timeline.update(&mut cx, |t, _| {
            t.diff.pointed(CHAT, Some(("r1".into(), card, Some(("src/a.rs".into(), row)))), true);
            t.diff.card_in_view = true;
        });
        let (scene, vcx) = cx.add_window_view(|_, cx| {
            cx.observe(&shell, |_, _, cx| cx.notify()).detach();
            Scene { shell: shell.clone(), timeline: timeline.clone() }
        });
        redraw(vcx, &scene);
        vcx.update(|_, cx| assert!(!shell.read(cx).native_islands.hover.open(), "not before its 700 ms"));
        vcx.executor().advance_clock(Duration::from_millis(720));
        vcx.run_until_parked();
        redraw(vcx, &scene);
        vcx.update(|_, cx| {
            let s = shell.read(cx);
            let target = s.native_islands.hover.target.clone().expect("the preview opened");
            assert_eq!((target.run.as_str(), target.path.as_str()), ("r1", "src/a.rs"));
            // Above the row, as tall as its five rows and its chrome, told to the list.
            let placed = s.native_islands.placed.unwrap();
            assert_eq!(placed.h, diffview::chrome() + 5. * diffview::LINE);
            assert_eq!(placed.y + placed.h, row.y - diffview::OFFSET);
            let shown = timeline.read(cx).diff.shown.expect("the list knows where it shows");
            assert_eq!((shown.x, shown.y), (placed.x - 100., placed.y - 60.));
            assert!(!s.surfaces.has(crate::timeline::islands::DIFF_SURFACE), "no diff page");
        });
        let said = told(&mut wire);
        assert!(!said.contains("\"diff\"") && !said.contains("island:diff"), "no diff page: {said}");
        // Escape, as the list counts it: closed.
        vcx.update(|_, cx| timeline.update(cx, |t, _| t.diff.escape += 1));
        redraw(vcx, &scene);
        vcx.update(|_, cx| {
            assert!(!shell.read(cx).native_islands.hover.open());
            assert!(timeline.read(cx).diff.shown.is_none());
        });
        cx.quit();
    }
}
