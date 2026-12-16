//! What a native layer draws, in its own window over the shell's: ⌘K's sheet as
//! search-palette.css writes it, the dialogs as cx.css's `.cx-dialog`, the image viewer as
//! media/image-viewer.css, each in the theme's inks (kit/overlay_ink.rs). The pointer is this
//! window's; the keys are the shell's (mod.rs `Layer::sink`).
use super::dialog::{self, Dialog, Tone};
use super::palette::{self, Category, Laid, Palette};
use super::viewer::{self, Viewer};
use super::window::Backdrop;
use super::{Content, Layer, Picture};
use crate::kit::confirm;
use crate::kit::css::Shadow;
use crate::kit::elements::surface;
use crate::kit::fonts::Tracking;
use crate::kit::icon;
use crate::kit::style::Corners;
use crate::kit::text::{Type, Typeset};
use crate::kit::theme::Surface;
use crate::textfield::{self, FieldStyle};
use gpui::{
    AnyElement, BoxShadow, Context, CursorStyle, Div, FontWeight, HighlightStyle, ImageSource, InteractiveElement, IntoElement, MouseButton, MouseDownEvent,
    MouseMoveEvent, MouseUpEvent, ObjectFit, ParentElement, Render, ScrollWheelEvent, SharedString, Stateful, StatefulInteractiveElement, Styled, StyledImage as _,
    StyledText, Window, canvas, div, img, point, prelude::FluentBuilder, px,
};

/// ⌘K's query (`.gs-input`: 20px/28px) and a dialog's text (`.cx-dialog`: 15px/20px).
pub(super) const QUERY: f32 = 20.;
pub(super) const DIALOG_TEXT: f32 = 15.;

const fn kind(size: f32, line: f32, weight: f32) -> Type {
    Type { size, line, weight: FontWeight(weight), tracking: Tracking::Body }
}

/// ⌘K's running text (`.glass-search`: 16px/1.4), its small text (15px/20px), a key (14px/20px).
const SEARCH: Type = kind(16., 22.4, 400.);
const SEARCH_SMALL: Type = kind(15., 20., 400.);
const SEARCH_KEY: Type = kind(14., 20., 400.);
const SEARCH_QUERY: Type = kind(QUERY, 28., 400.);
/// A dialog's text and a form's title (`.cx-dialog`, `.cx-dialog h2`), what went wrong under a
/// field. A dialog's own title and text are the confirmation sheet's (kit/confirm.rs).
pub(super) const DIALOG: Type = kind(DIALOG_TEXT, 20., 400.);
pub(super) const DIALOG_TITLE: Type = kind(16., 20., 600.);
pub(super) const DIALOG_ERROR: Type = kind(13., 18., 400.);
/// The viewer's (`.iv`: 400 14.5px/22px).
const VIEWER: Type = kind(14.5, 22., 400.);

/// The text of the layer's field, for the one laid in the shell's window.
pub(super) fn field_type(layer: &Layer) -> Type {
    match layer.content {
        Content::Palette(_) => SEARCH_QUERY,
        _ => DIALOG,
    }
}

/// A dialog with a field: its title's one line (the sheet's title: 16/22) and the gap under it.
const FIELD_TITLE: f32 = confirm::TITLE.line;
const FIELD_GAP: f32 = 14.;

/// The dialog's box in the window, for one with a field: its height is what its parts come to
/// (the margin, the title, the field, what went wrong, the capsules), so the field in the
/// shell's window lies where the sheet shows it.
fn field_dialog_rect(dialog: &Dialog, window: (f32, f32)) -> [f32; 4] {
    let w = dialog::WIDTH.min(window.0 - 32.).max(0.);
    let h = dialog::PADDING * 2. + FIELD_TITLE + FIELD_GAP + dialog::FIELD + if dialog.error.is_some() { 8. + 18. } else { 0. } + confirm::ACTIONS_GAP + dialog::BUTTON;
    [((window.0 - w) / 2.).round(), ((window.1 - h) / 2.).round(), w, h]
}

/// Where the layer's field is in the window: the band of its line, its text inside it.
pub(super) fn field_rect(layer: &Layer) -> Option<[f32; 4]> {
    match &layer.content {
        Content::Palette(_) => {
            let [x, y, w, _] = palette::sheet_rect(layer.size);
            let inset = layer.theme.overlay.search.sheet.inset();
            Some([x + inset + 18., y + inset, (w - 2. * inset - 36.).max(0.), palette::FIELD])
        }
        Content::Dialog(dialog) if dialog.field.is_some() => {
            let [x, y, w, _] = field_dialog_rect(dialog, layer.size);
            // The field's border and its padding (`padding: 0 11px` inside a 1px border).
            Some([x + dialog::PADDING + 12., y + dialog::PADDING + FIELD_TITLE + FIELD_GAP, (w - 2. * dialog::PADDING - 24.).max(0.), dialog::FIELD])
        }
        _ => None,
    }
}

/// Where each of the layer's fields is in the window, in ⇥'s order: the one of ⌘K or of a
/// dialog, or each of a form's.
pub(super) fn field_rects(layer: &Layer) -> Vec<[f32; 4]> {
    match &layer.content {
        Content::Form(form) => super::form::text_rects(form, layer.size),
        _ => field_rect(layer).into_iter().collect(),
    }
}

fn shadows(list: &[Shadow]) -> Vec<BoxShadow> {
    // GPUI's blur is CSS's sigma, half its radius (kit/elements.rs).
    list.iter().filter(|s| !s.inset).map(|s| BoxShadow { color: s.color, offset: point(px(s.x), px(s.y)), blur_radius: px(s.blur / 2.), spread_radius: px(s.spread) }).collect()
}

impl Layer {
    /// Under the sheet: the backdrop that blurs the app behind this window, put where the sheet
    /// was painted, once and again when it moved (window.rs). After the frame: AppKit's views
    /// are not changed while one is drawn.
    fn backdrop_probe(&self, blur: Option<(f32, f32)>, radius: f32) -> impl IntoElement + use<> {
        let last = self.backdrop.clone();
        let squircle = self.theme.corners == Corners::Squircle;
        canvas(
            |_, _, _| (),
            move |bounds, _, window, cx| {
                let rect = [f32::from(bounds.origin.x), f32::from(bounds.origin.y), f32::from(bounds.size.width), f32::from(bounds.size.height)];
                let wanted = blur.map(|(blur, saturate)| Backdrop { rect, radius, squircle, blur, saturate });
                if last.get() != wanted {
                    last.set(wanted);
                    let handle = window.window_handle();
                    cx.defer(move |cx| {
                        let _ = handle.update(cx, |_, window, _| super::window::backdrop(window, wanted.as_ref()));
                    });
                }
            },
        )
        .absolute()
        .inset_0()
    }

    /// A sheet: the style's surface, the backdrop under it, and what it holds inside its rim.
    pub(super) fn sheet(&self, s: &Surface, blur: Option<(f32, f32)>) -> Div {
        surface(s, self.theme.corners).child(self.backdrop_probe(blur, s.radius))
    }

    // ── ⌘K ──────────────────────────────────────────────────────────────────────

    fn render_palette(&self, palette: &Palette, strip: Option<[f32; 4]>, cx: &mut Context<Self>) -> AnyElement {
        let ink = self.theme.overlay.search.clone();
        let font = self.theme.font;
        let [x, y, w, h] = palette::sheet_rect(self.size);
        let inset = ink.sheet.inset();
        let panel = self.panel_height();
        let field = self.field().map(|field| {
            textfield::mirror(field, FieldStyle { text: ink.text_active, placeholder: ink.placeholder, caret: ink.caret, selection: ink.selection, size: QUERY })
        });

        let filters = palette::FILTERS.iter().enumerate().map(|(at, filter)| {
            let (filter, on) = (*filter, *filter == palette.filter);
            div()
                .id(("gs-filter", at))
                .flex_none()
                .h(px(35.))
                .px(px(13.))
                .flex()
                .items_center()
                .rounded_full()
                .typeset(kind(16., 20., 400.), font)
                .text_color(if on { ink.text_active } else { ink.text })
                .when(on, |d| d.bg(ink.highlight))
                .when(!on, |d| d.hover(|s| s.bg(ink.filter_hover)))
                .cursor_pointer()
                .on_click(cx.listener(move |layer, _, _, cx| layer.set_filter(filter, cx)))
                .child(filter.label())
        });

        let mut rows: Vec<AnyElement> = Vec::new();
        for laid in palette.laid() {
            match laid {
                Laid::Label { group, y } => {
                    if y + palette::LABEL < palette.scroll || y > palette.scroll + panel {
                        continue;
                    }
                    rows.push(
                        div()
                            .absolute()
                            .left(px(palette::SIDE + 8.))
                            .right(px(palette::SIDE + 8.))
                            .top(px(y - palette.scroll))
                            .h(px(palette::LABEL))
                            .flex()
                            .items_center()
                            .typeset(SEARCH_SMALL, font)
                            .text_color(ink.muted)
                            .child(palette.groups[group].label)
                            .into_any_element(),
                    );
                }
                Laid::Row { row, item, y } => {
                    if y + palette::ROW < palette.scroll || y > palette.scroll + panel {
                        continue;
                    }
                    let item = &palette.items[item];
                    let active = row == palette.active;
                    let mark = if item.category == Category::Agents {
                        div().size(px(8.)).rounded_full().bg(if active { ink.dot_active } else { ink.dot }).into_any_element()
                    } else {
                        icon(if item.icon.is_empty() { "cube" } else { item.icon }).size(px(18.)).color(ink.icon).into_any_element()
                    };
                    let matched = palette::highlight(&item.label, &palette.query);
                    let title = StyledText::new(SharedString::from(item.label.clone()))
                        .with_highlights(matched.into_iter().map(|range| (range, HighlightStyle { color: Some(ink.matched), ..Default::default() })));
                    let meta = (item.project.is_some() || item.time.is_some() || !item.shortcut.is_empty()).then(|| {
                        div()
                            .flex()
                            .flex_none()
                            .items_center()
                            .gap(px(16.))
                            .typeset(SEARCH_SMALL, font)
                            .text_color(ink.muted)
                            .when_some(item.project.clone(), |d, project| d.child(div().max_w(px(320.)).truncate().child(project)))
                            .when_some(item.time.clone(), |d, time| d.child(div().min_w(px(32.)).flex().justify_end().child(time)))
                            .when(!item.shortcut.is_empty(), |d| {
                                d.child(div().flex().items_center().gap(px(3.)).children(item.shortcut.iter().map(|key| {
                                    div().min_w(px(20.)).h(px(20.)).px(px(4.)).rounded(px(4.)).bg(ink.key).text_color(ink.key_text).typeset(SEARCH_KEY, font).flex().items_center().justify_center().child(*key)
                                })))
                            })
                    });
                    rows.push(
                        div()
                            .id(("gs-row", row))
                            .absolute()
                            .left(px(palette::SIDE))
                            .right(px(palette::SIDE))
                            .top(px(y - palette.scroll))
                            .h(px(palette::ROW))
                            .flex()
                            .items_center()
                            .gap(px(10.))
                            .px(px(11.))
                            .typeset(SEARCH.line(22.), font)
                            .text_color(if active { ink.text_active } else { ink.text })
                            .cursor_pointer()
                            // The row in front: its ground, a hair shorter than the row (`::before`).
                            .when(active, |d| d.child(div().absolute().left_0().right_0().top(px(0.75)).bottom(px(0.75)).rounded(px(7.)).bg(ink.highlight)))
                            .child(div().flex_none().w(px(16.)).h(px(18.)).flex().items_center().justify_center().child(mark))
                            .child(div().flex_1().min_w_0().truncate().child(title))
                            .children(meta)
                            .on_mouse_move(cx.listener(move |layer, _: &MouseMoveEvent, _, cx| layer.hover_row(row, cx)))
                            .on_click(cx.listener(move |layer, _, _, cx| layer.choose(Some(row), cx)))
                            .into_any_element(),
                    );
                }
            }
        }
        let empty = (palette.count() == 0).then(|| {
            div()
                .absolute()
                .inset_0()
                .flex()
                .flex_col()
                .items_center()
                .pt(px(54.))
                .px(px(18.))
                .typeset(SEARCH, font)
                .text_color(ink.text)
                .child(cadrega_i18n::t("shell.dialog.noResultsFound"))
                .child(div().mt(px(8.)).typeset(kind(14., 19.6, 400.), font).text_color(ink.muted).child(cadrega_i18n::t("shell.dialog.tryADifferentSearchOr")))
        });
        let thumb = self.scrolled.and(palette.thumb(panel)).map(|(top, height)| div().absolute().right(px(1.)).top(px(top)).w(px(8.)).h(px(height)).rounded(px(8.)).bg(ink.thumb));
        let hint = |symbol: &'static str, words: &'static str| div().flex().items_center().gap(px(5.)).child(div().text_size(px(17.)).child(symbol)).child(words);

        let inside = div()
            .absolute()
            .top(px(inset))
            .left(px(inset))
            .right(px(inset))
            .bottom(px(inset))
            .flex()
            .flex_col()
            .overflow_hidden()
            .child(
                div()
                    .flex_none()
                    .h(px(palette::FIELD))
                    .px(px(18.))
                    .flex()
                    .items_center()
                    .border_b_1()
                    .border_color(ink.field_rule)
                    .typeset(SEARCH_QUERY, font)
                    .children(field),
            )
            .child(
                div()
                    .flex_none()
                    .h(px(palette::FILTERS_BAND))
                    .px(px(10.))
                    .flex()
                    .items_center()
                    .border_b_1()
                    .border_color(if palette.scroll > 2. { ink.scrolled_rule } else { gpui::transparent_black() })
                    .children(filters),
            )
            .child(
                div()
                    .id("gs-panel")
                    .relative()
                    .flex_1()
                    .min_h_0()
                    .overflow_hidden()
                    .on_scroll_wheel(cx.listener(|layer, e: &ScrollWheelEvent, window, cx| {
                        let delta = e.delta.pixel_delta(window.line_height());
                        layer.scroll_rows(f32::from(delta.y), cx);
                        cx.stop_propagation();
                    }))
                    .children(rows)
                    .children(empty)
                    .children(thumb),
            )
            .child(
                div()
                    .flex_none()
                    .h(px(palette::FOOT))
                    .px(px(18.))
                    .flex()
                    .items_center()
                    .gap(px(20.))
                    .overflow_hidden()
                    .border_t_1()
                    .border_color(ink.foot_rule)
                    .bg(ink.foot)
                    .typeset(SEARCH_SMALL, font)
                    .text_color(ink.foot_text)
                    .child(hint("↑↓", cadrega_i18n::t("shell.dialog.select")))
                    .child(hint("↵", cadrega_i18n::t("shell.dialog.open")))
                    .child(hint("⌥←→", cadrega_i18n::t("shell.dialog.changeFilter"))),
            );

        div()
            .id("overlay-search")
            .size_full()
            .relative()
            .child(scrim(ink.scrim, strip))
            // A press beside the sheet that also ends beside it lets go (`startedOutside`).
            .on_mouse_down(MouseButton::Left, cx.listener(|layer, e: &MouseDownEvent, _, _| layer.press = Some((f32::from(e.position.x), f32::from(e.position.y)))))
            .on_mouse_up(MouseButton::Left, cx.listener(|layer, _: &MouseUpEvent, _, cx| {
                if layer.press.take().is_some() {
                    layer.cancel(cx);
                }
            }))
            .child(
                self.sheet(&ink.sheet, Some((ink.blur, ink.saturate)))
                    .absolute()
                    .left(px(x))
                    .top(px(y))
                    .w(px(w))
                    .h(px(h))
                    .on_mouse_down(MouseButton::Left, cx.listener(|layer, _: &MouseDownEvent, _, cx| {
                        layer.press = None;
                        cx.stop_propagation();
                    }))
                    .on_mouse_up(MouseButton::Left, cx.listener(|layer, _: &MouseUpEvent, _, cx| {
                        layer.press = None;
                        cx.stop_propagation();
                    }))
                    .child(inside),
            )
            .into_any_element()
    }

    // ── Dialogs ─────────────────────────────────────────────────────────────────

    /// A capsule of a dialog's foot (kit/confirm.rs): «Annulla» raised (no tone), the pearl that
    /// confirms, or the red that destroys. As wide as its words, 36 high.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn dialog_button(&self, id: &'static str, label: String, tone: Option<Tone>, enabled: bool, window: &Window, cx: &mut Context<Self>, press: fn(&mut Layer, &mut Context<Layer>)) -> Stateful<Div> {
        let which = match tone {
            None => confirm::Capsule::Cancel,
            Some(Tone::Primary) => confirm::Capsule::Confirm,
            // The page's own rule turns it grey under the pointer (`button:hover` outweighs
            // `.is-danger`): here it stays what it says it is.
            Some(Tone::Danger) => confirm::Capsule::Destroy,
        };
        let measure = confirm::Shaped { window, font: self.theme.font };
        confirm::capsule(id, label, which, false, enabled, &self.theme.overlay.confirm, self.theme.font, self.theme.corners, &measure)
            .debug_selector(move || id.to_string())
            .when(enabled, |d| d.on_click(cx.listener(move |layer, _, _, cx| press(layer, cx))))
    }

    /// A dialog, in the confirmation sheet's grammar (kit/confirm.rs): its signal beside the
    /// title, its text at its own measure, two capsules at the foot, and no height but what
    /// those come to. One with a field is the same sheet without a signal: its title on one
    /// line, the field, the capsules.
    fn render_dialog(&self, dialog: &Dialog, strip: Option<[f32; 4]>, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let ink = self.theme.overlay.dialog.clone();
        let look = self.theme.overlay.confirm.clone();
        let font = self.theme.font;
        let text = self.text(cx);
        let w = dialog::WIDTH.min(self.size.0 - 32.).max(0.);
        let field = self.field().filter(|_| dialog.field.is_some()).map(|field| {
            // The field has the keys while its dialog shows: its border as `:focus`.
            let around = Surface { border: ink.field.border.map(|(width, _)| (width, ink.field_focus)), ..ink.field.clone() };
            surface(&around, self.theme.corners).h(px(dialog::FIELD)).child(
                // A long line scrolls inside the field (textfield.rs `fit_scroll`), cut to it.
                div().absolute().left(px(12.)).right(px(12.)).top_0().bottom_0().flex().items_center().overflow_hidden().child(textfield::mirror(
                    field,
                    FieldStyle { text: ink.title, placeholder: ink.body, caret: ink.title, selection: ink.field_selection, size: DIALOG_TEXT },
                )),
            )
        });
        let with_field = field.is_some();
        let cancel = dialog.cancel.clone().map(|label| self.dialog_button("dialog-cancel", label, None, dialog.can_cancel(), window, cx, |layer, cx| layer.cancel(cx)));
        let action = self.dialog_button("dialog-action", dialog.action_label().to_string(), Some(dialog.tone), dialog.can_confirm(&text), window, cx, |layer, cx| layer.confirm(cx));
        let actions: Vec<Stateful<Div>> = cancel.into_iter().chain([action]).collect();
        let inside = if with_field {
            div()
                .p(px(dialog::PADDING))
                .flex()
                .flex_col()
                // One line over a field, so the field lies where the shell's window has it.
                .child(div().h(px(FIELD_TITLE)).mb(px(FIELD_GAP)).truncate().typeset(confirm::TITLE, font).text_color(look.title).child(dialog.title.clone()))
                .children(field)
                .children(dialog.error.clone().map(|words| div().mt(px(8.)).h(px(18.)).truncate().typeset(DIALOG_ERROR, font).text_color(ink.error).child(words)))
                .child(div().mt(px(confirm::ACTIONS_GAP)).flex().justify_end().gap(px(confirm::ACTION_GAP)).children(actions))
        } else {
            let words = confirm::Words { title: &dialog.title, body: dialog.body.as_deref(), note: None, cancel: dialog.cancel.as_deref(), action: dialog.action_label() };
            confirm::content(&words, dialog.signal(), &look, font, self.theme.corners, actions)
        };
        let sheet = self
            .sheet(&ink.sheet, ink.blur.map(|blur| (blur, 1.3)))
            .debug_selector(|| "dialog-sheet".into())
            .w(px(w))
            .typeset(DIALOG, font)
            .text_color(look.title)
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(inside.relative());
        div()
            .id("overlay-dialog")
            .size_full()
            .relative()
            .flex()
            .items_center()
            .justify_center()
            .child(scrim(ink.scrim, strip))
            // A press on the backdrop lets the dialog go (`onPointerDown` on `.cx-backdrop`).
            .on_mouse_down(MouseButton::Left, cx.listener(|layer, _: &MouseDownEvent, _, cx| layer.cancel(cx)))
            .child(sheet)
            .into_any_element()
    }

    // ── The viewer ──────────────────────────────────────────────────────────────

    /// A control of the viewer's bar (`.iv-control`): the surface, the veil under the pointer.
    /// A press on it is its own, never one on nothing.
    fn control(&self, id: &'static str, cx: &mut Context<Self>) -> Stateful<Div> {
        let ink = &self.theme.overlay.viewer;
        let hover = ink.control_hover;
        surface(&ink.control, Corners::Round)
            .id(id)
            .group(id)
            .flex_none()
            .h(px(viewer::CONTROL))
            .flex()
            .items_center()
            .text_color(ink.text)
            .cursor_pointer()
            .child(div().absolute().inset_0().rounded_full().group_hover(id, move |s| s.bg(hover)))
            .on_mouse_down(MouseButton::Left, cx.listener(|layer, _: &MouseDownEvent, _, cx| {
                layer.press = None;
                cx.stop_propagation();
            }))
    }

    /// A round control with one icon.
    fn circle(&self, id: &'static str, glyph: &'static str, cx: &mut Context<Self>, press: fn(&mut Layer, &mut Context<Layer>)) -> Stateful<Div> {
        self.control(id, cx).w(px(viewer::CONTROL)).justify_center().child(div().relative().child(icon(glyph).size(px(20.)))).on_click(cx.listener(move |layer, _, _, cx| press(layer, cx)))
    }

    fn render_viewer(&self, viewer: &Viewer, strip: Option<[f32; 4]>, cx: &mut Context<Self>) -> AnyElement {
        let ink = self.theme.overlay.viewer.clone();
        let font = self.theme.font;
        let size = self.size;
        let [sx, sy, sw, sh] = Viewer::stage(size);
        let percent = viewer.percent(size);
        let can_pan = viewer.zoom.scale > 1.;
        let dragging = self.drag.is_some();

        let picture = match (&self.picture, viewer.picture(size)) {
            (Picture::Ready(picture), Some([x, y, w, h])) => Some(
                div()
                    .id("iv-image")
                    .absolute()
                    .left(px(x))
                    .top(px(y))
                    .w(px(w))
                    .h(px(h))
                    .border_1()
                    .border_color(ink.picture_edge)
                    .shadow(shadows(&ink.picture_shadow))
                    .when(can_pan, |d| d.cursor(if dragging { CursorStyle::ClosedHand } else { CursorStyle::OpenHand }))
                    .child(img(ImageSource::Render(picture.clone())).size_full().object_fit(ObjectFit::Fill))
                    // A picture larger than its fit is held and moved.
                    .on_mouse_down(MouseButton::Left, cx.listener(|layer, e: &MouseDownEvent, _, cx| {
                        if let Content::Viewer(viewer) = &layer.content
                            && viewer.zoom.scale > 1.
                        {
                            layer.drag = Some(((f32::from(e.position.x), f32::from(e.position.y)), (viewer.zoom.x, viewer.zoom.y)));
                            cx.notify();
                        }
                    }))
                    .into_any_element(),
            ),
            (Picture::Failed, _) => Some(
                div()
                    .absolute()
                    .left(px(sx))
                    .top(px(sy))
                    .w(px(sw))
                    .h(px(sh))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(div().px(px(32.)).py(px(24.)).rounded(px(12.)).bg(ink.missing).text_color(ink.missing_text).child(cadrega_i18n::t("shell.dialog.imageUnavailable")))
                    .into_any_element(),
            ),
            _ => None,
        };

        let nav = |this: &Layer, cx: &mut Context<Self>, id: &'static str, glyph: &'static str, left: bool, press: fn(&mut Layer, &mut Context<Layer>)| {
            div()
                .absolute()
                .top(px(viewer::BAR))
                .bottom(px(viewer::FOOT))
                .w(px(viewer::GUTTER))
                .when(left, |d| d.left_0())
                .when(!left, |d| d.right_0())
                .flex()
                .items_center()
                .justify_center()
                .child(this.circle(id, glyph, cx, press))
        };
        let navs = viewer.many().then(|| {
            [
                nav(self, cx, "iv-prev", "left", true, |layer, cx| layer.viewer_key(viewer::Key::Go(-1), cx)),
                nav(self, cx, "iv-next", "right", false, |layer, cx| layer.viewer_key(viewer::Key::Go(1), cx)),
            ]
        });

        // The zoom: «−», what shows now (a press fits the picture again), «+».
        let step = |cx: &mut Context<Self>, id: &'static str, glyph: &'static str, key: viewer::Key| {
            let hover = ink.control_hover;
            div()
                .id(id)
                .relative()
                .h_full()
                .w(px(30.))
                .flex()
                .items_center()
                .justify_center()
                .rounded_full()
                .hover(move |s| s.bg(hover))
                .child(icon(glyph).size(px(16.)))
                .on_click(cx.listener(move |layer, _, _, cx| layer.viewer_key(key, cx)))
        };
        let zoom = self
            .control("iv-zoom", cx)
            .when(percent.is_none(), |d| d.opacity(0.6))
            .child(step(cx, "iv-zoom-out", "minus", viewer::Key::Step(-1)))
            .child(
                div()
                    .id("iv-zoom-fit")
                    .relative()
                    .h_full()
                    .min_w(px(52.))
                    .px(px(4.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(percent.map_or_else(|| "—".to_string(), |p| format!("{p}%")))
                    .on_click(cx.listener(|layer, _, _, cx| layer.viewer_key(viewer::Key::Fit, cx))),
            )
            .child(step(cx, "iv-zoom-in", "plus", viewer::Key::Step(1)));
        let ready = matches!(self.picture, Picture::Ready(_));
        let bar = div()
            .absolute()
            .top_0()
            .left_0()
            .right_0()
            .h(px(viewer::BAR))
            .pl(px(9. + viewer::BAR_INSET))
            .pr(px(9.))
            .flex()
            .items_center()
            .child(
                self.control("iv-title", cx)
                    .px(px(13.))
                    .gap(px(9.))
                    .cursor_default()
                    .child(div().relative().child(icon("image").size(px(18.))))
                    .child(div().relative().max_w(px(260.)).truncate().child(viewer.title().to_string())),
            )
            .child(
                div()
                    .ml_auto()
                    .flex()
                    .items_center()
                    .gap(px(viewer::GAP))
                    .child(zoom)
                    .child(self.control("iv-open", cx).px(px(13.)).when(!ready, |d| d.opacity(0.6)).child(div().relative().child(cadrega_i18n::t("common.open"))).on_click(cx.listener(|layer, _, _, cx| layer.open_picture(cx))))
                    .child(self.circle("iv-copy", "copy", cx, |layer, cx| layer.copy_picture(cx)).when(!ready, |d| d.opacity(0.6)))
                    .child(self.circle("iv-save", "download", cx, |layer, cx| layer.save_picture(cx)).when(!ready, |d| d.opacity(0.6)))
                    .child(self.circle("iv-close", "close", cx, |layer, cx| layer.cancel(cx))),
            );

        div()
            .id("overlay-viewer")
            .size_full()
            .relative()
            .child(scrim(ink.scrim, strip))
            .typeset(VIEWER, font)
            .text_color(ink.text)
            .on_mouse_down(MouseButton::Left, cx.listener(|layer, e: &MouseDownEvent, _, _| layer.press = Some((f32::from(e.position.x), f32::from(e.position.y)))))
            .on_mouse_move(cx.listener(|layer, e: &MouseMoveEvent, _, cx| {
                let Some(((px0, py0), (zx, zy))) = layer.drag else { return };
                if e.pressed_button != Some(MouseButton::Left) {
                    layer.drag = None;
                    return cx.notify();
                }
                let size = layer.size;
                if let Content::Viewer(viewer) = &mut layer.content {
                    let (dx, dy) = (zx + f32::from(e.position.x) - px0 - viewer.zoom.x, zy + f32::from(e.position.y) - py0 - viewer.zoom.y);
                    if viewer.pan_by(dx, dy, size) {
                        cx.notify();
                    }
                }
            }))
            // A click on nothing closes: under five points of travel, off the picture and the
            // controls (theirs never come here).
            .on_mouse_up(MouseButton::Left, cx.listener(|layer, e: &MouseUpEvent, _, cx| {
                let held = layer.drag.take().is_some();
                let Some((x0, y0)) = layer.press.take() else { return };
                let at = (f32::from(e.position.x), f32::from(e.position.y));
                let on_picture = matches!(&layer.content, Content::Viewer(viewer) if viewer.on_picture(at, layer.size) || viewer.on_picture((x0, y0), layer.size));
                if held {
                    cx.notify();
                }
                if (at.0 - x0).hypot(at.1 - y0) < 5. && !on_picture {
                    layer.cancel(cx);
                }
            }))
            // ⌃ with two fingers zooms at the pointer; two fingers alone move a larger picture.
            .on_scroll_wheel(cx.listener(|layer, e: &ScrollWheelEvent, window, cx| {
                let delta = e.delta.pixel_delta(window.line_height());
                let (dx, dy) = (f32::from(delta.x), f32::from(delta.y));
                let size = layer.size;
                let Content::Viewer(viewer) = &mut layer.content else { return };
                if e.modifiers.control || e.modifiers.platform {
                    viewer.zoom_at(-dy, (f32::from(e.position.x), f32::from(e.position.y)), size);
                    cx.notify();
                } else if viewer.pan_by(dx, dy, size) {
                    cx.notify();
                }
            }))
            .children(picture)
            .children(navs.into_iter().flatten())
            .child(bar)
            .into_any_element()
    }
}

impl Render for Layer {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // The shell's traffic lights lie under the layer's window: their band stays clear of
        // the scrim, and a press there is theirs, never one that lets the layer go.
        let lights = super::window::traffic_lights(window);
        let strip = super::window::traffic_strip(&lights);
        let drawn = match &self.content {
            Content::Palette(palette) => self.render_palette(palette, strip, cx),
            Content::Dialog(dialog) => self.render_dialog(dialog, strip, window, cx),
            Content::Viewer(viewer) => self.render_viewer(viewer, strip, cx),
            Content::Form(form) => super::form::render(self, form, strip, window, cx),
        };
        // A press on the layer in an app that is not in front brings it in front: its window
        // never takes the keyboard, so nothing else would give the shell's window the keys.
        // Never in a Collaudo in the background, which shows no window to press.
        div()
            .size_full()
            .relative()
            .capture_any_mouse_down(|_, _, cx| {
                if !crate::collaudo::background() {
                    cx.activate(true);
                }
            })
            .child(drawn)
            .when_some(strip, |d, strip| d.child(traffic_band(strip, lights)))
    }
}

/// The layer's scrim over the whole window but the band of the traffic lights (`strip`), which
/// stay as the window draws them.
pub(super) fn scrim(color: gpui::Hsla, strip: Option<[f32; 4]>) -> Div {
    let band = || div().absolute().bg(color);
    match strip {
        None => band().inset_0(),
        Some([x, y, w, h]) => div()
            .absolute()
            .inset_0()
            .child(band().left_0().right_0().top_0().h(px(y)))
            .child(band().left_0().top(px(y)).w(px(x)).h(px(h)))
            .child(band().left(px(x + w)).right_0().top(px(y)).h(px(h)))
            .child(band().left_0().right_0().top(px(y + h)).bottom_0()),
    }
}

/// Over the traffic lights' band: nothing drawn, every press kept from the layer, and one on a
/// light handed to the shell's window's own button (`press_traffic_light`).
fn traffic_band(strip: [f32; 4], lights: Vec<super::window::Light>) -> impl IntoElement {
    div()
        .id("overlay-traffic-lights")
        .absolute()
        .left(px(strip[0]))
        .top(px(strip[1]))
        .w(px(strip[2]))
        .h(px(strip[3]))
        .occlude()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_mouse_up(MouseButton::Left, move |e: &MouseUpEvent, window, cx| {
            cx.stop_propagation();
            if let Some(kind) = super::window::traffic_light_at(&lights, (f32::from(e.position.x), f32::from(e.position.y))) {
                super::window::press_traffic_light(window, kind);
            }
        })
}

#[cfg(test)]
mod tests {
    use super::super::window::{LIGHTS, PRESSED, traffic_light_at, traffic_strip};
    use super::*;
    use crate::kit::Theme;
    use gpui::TestAppContext;

    /// The traffic lights of a window as AppKit lays them: 14 round, from 20 in, 6 apart.
    fn lights() -> Vec<super::super::window::Light> {
        vec![(0, [20., 13., 14., 14.]), (1, [40., 13., 14., 14.]), (2, [60., 13., 14., 14.])]
    }

    #[test]
    fn the_traffic_lights_band_runs_from_the_corner_past_the_last_light() {
        assert_eq!(traffic_strip(&lights()), Some([0., 0., 82., 35.]));
        assert_eq!(traffic_strip(&[]), None, "full screen, or no window of AppKit's: no band");
        assert_eq!(traffic_light_at(&lights(), (27., 20.)), Some(0));
        assert_eq!(traffic_light_at(&lights(), (55., 20.)), Some(1), "a little wider than drawn");
        assert_eq!(traffic_light_at(&lights(), (67., 26.)), Some(2));
        assert_eq!(traffic_light_at(&lights(), (5., 5.)), None, "the band round them is nobody's");
    }

    #[test]
    fn a_press_on_the_traffic_lights_is_theirs_and_never_lets_the_layer_go() {
        LIGHTS.with(|l| *l.borrow_mut() = Some(lights()));
        PRESSED.with(|p| p.borrow_mut().clear());
        let mut app = TestAppContext::single();
        app.update(crate::kit::init);
        let content = Content::Dialog(dialog::of("confirm", &serde_json::json!({ "title": "Sicuro?" }), &[]).unwrap());
        let (layer, cx) = app.add_window_view(|window, cx| Layer::new(content, Theme::flat_dark(), (f32::from(window.viewport_size().width), f32::from(window.viewport_size().height)), None, cx));
        let asked = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let heard = asked.clone();
        cx.update(|_, cx| cx.subscribe(&layer, move |_, event: &super::super::LayerEvent, _| heard.borrow_mut().push(event.clone())).detach());
        cx.run_until_parked();
        // The close button, the zoom button, the band between: theirs, the dialog stays.
        for at in [(27., 20.), (67., 20.), (5., 5.)] {
            cx.simulate_click(point(px(at.0), px(at.1)), Default::default());
            cx.run_until_parked();
        }
        assert!(asked.borrow().is_empty(), "the layer stays: {:?}", asked.borrow());
        assert_eq!(PRESSED.with(|p| p.borrow().clone()), [0, 2], "the window's own close and zoom");
        // The backdrop past the band still lets it go.
        cx.simulate_click(point(px(200.), px(200.)), Default::default());
        cx.run_until_parked();
        assert_eq!(asked.borrow().as_slice(), [super::super::LayerEvent::Close]);
        LIGHTS.with(|l| *l.borrow_mut() = None);
    }

    #[test]
    fn without_traffic_lights_the_scrim_covers_the_whole_window() {
        LIGHTS.with(|l| *l.borrow_mut() = None);
        let mut app = TestAppContext::single();
        app.update(crate::kit::init);
        let content = Content::Dialog(dialog::of("confirm", &serde_json::json!({ "title": "Sicuro?" }), &[]).unwrap());
        let (layer, cx) = app.add_window_view(|window, cx| Layer::new(content, Theme::flat_dark(), (f32::from(window.viewport_size().width), f32::from(window.viewport_size().height)), None, cx));
        let closed = std::rc::Rc::new(std::cell::Cell::new(false));
        let heard = closed.clone();
        cx.update(|_, cx| cx.subscribe(&layer, move |_, _: &super::super::LayerEvent, _| heard.set(true)).detach());
        cx.run_until_parked();
        // No band: a press in the corner is the backdrop's, as before.
        cx.simulate_click(point(px(20.), px(20.)), Default::default());
        cx.run_until_parked();
        assert!(closed.get());
        let _ = layer;
    }
}
