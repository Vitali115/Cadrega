//! The address field's suggestions in the native row (docs/browser.md, «Suggerimenti nel campo
//! indirizzo»), as the web build's field shows them (BrowserAddress.tsx): the pages and the past
//! searches that match, the best completed inline, the text as a web search last.
//!
//! The ranking is the helper's (packages/browser/src/omnibox.ts, on the history the browser host
//! keeps): the row asks with each change of the text (`browser.suggest`) and shows the answer to
//! its latest question (`surface.suggestions`). What the keys do is here, a port of that module's
//! `keyed`, its tests beside it. The completion is the field's own selected text, so → and End
//! accept it and ⌫ takes it away as any selection; the list is a popover in the menus' sheet,
//! under the field, which the shell's window keeps the keyboard for.
use crate::kit::Theme;
use crate::kit::assets::icon;
use crate::kit::elements::surface;
use crate::kit::text::{Type, Typeset};
use gpui::{
    App, Context, FontWeight, HighlightStyle, ImageSource, IntoElement, MouseButton, ParentElement, Render, SharedString, StyledText, Styled, Window, div, img,
    prelude::*, px,
};
use serde::Deserialize;
use std::collections::HashMap;
use std::ops::Range;
use std::rc::Rc;

/// A row of the list, as the helper sends it. Marks are [start, end) in UTF-16 units of the text.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "kind")]
pub enum OmniRow {
    #[serde(rename = "page", rename_all = "camelCase")]
    Page {
        url: String,
        title: String,
        display: String,
        #[serde(default)]
        favicon: Option<String>,
        #[serde(default)]
        title_marks: Vec<(usize, usize)>,
        #[serde(default)]
        display_marks: Vec<(usize, usize)>,
        #[serde(default)]
        inline: bool,
        /// Open in another tab of the chat: «Passa alla scheda».
        #[serde(default)]
        tab_id: Option<String>,
    },
    #[serde(rename = "search")]
    Search {
        query: String,
        #[serde(default)]
        marks: Vec<(usize, usize)>,
        /// A search made before; not past, the text itself as a web search.
        #[serde(default)]
        past: bool,
    },
}

impl OmniRow {
    /// What × and ⇧⌦ forget: a page, or a past search (the web search is not the history's).
    pub fn forgettable(&self) -> bool {
        matches!(self, OmniRow::Page { .. } | OmniRow::Search { past: true, .. })
    }
}

/// What a key asks of the row, besides the new state.
#[derive(Clone, Debug, PartialEq)]
pub enum Effect {
    None,
    /// Enter on a chosen row.
    Open(usize),
    /// Enter with no row chosen: the field's text, completion included, as an address or a search.
    Go(String),
    /// ⇧⌦ on a chosen row.
    Forget(usize),
    /// Esc with the list open or a completion shown: the list closes, the field has what was typed.
    Restore(String),
    /// Esc with nothing open: the page's address back, and the field let go.
    Leave,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Key {
    Up,
    Down,
    Escape,
    Enter,
    ShiftDelete,
}

/// The field and its list: what the person typed (without the completion), the completion shown
/// selected after it, whether the list is open and which row is chosen, and whether the
/// completion was taken away until more is typed.
#[derive(Default)]
pub struct Omnibox {
    pub typed: String,
    pub completion: String,
    pub open: bool,
    pub highlight: Option<usize>,
    pub held: bool,
    pub rows: Vec<OmniRow>,
    /// The last question's number: only its answer is shown.
    pub asked: u64,
    /// The list's popover, while it is up.
    pub popover: Option<gpui::AnyWindowHandle>,
    /// Favicons decoded once each, by their data URL.
    pub icons: HashMap<String, ImageSource>,
}

impl Omnibox {
    /// The person changed the text: an insertion at its end may bring a completion, a deletion
    /// keeps it away (`edited`).
    pub fn edited(&mut self, text: &str, inserting: bool) {
        self.typed = text.to_string();
        self.completion.clear();
        self.open = true;
        self.highlight = None;
        self.held = !inserting;
    }

    pub fn accepts(&self, seq: u64) -> bool {
        self.open && seq == self.asked
    }

    /// The helper's answer to question `seq`: the rows, and the completion to show if the field
    /// may show one (none to an older question, none while held).
    pub fn answered(&mut self, seq: u64, completion: String, rows: Vec<OmniRow>) -> Option<String> {
        if !self.accepts(seq) {
            return None;
        }
        self.rows = rows;
        if let Some(h) = self.highlight {
            if h >= self.rows.len() {
                self.highlight = self.rows.len().checked_sub(1);
            }
        }
        if self.held || completion.is_empty() {
            return None;
        }
        self.completion = completion.clone();
        Some(completion)
    }

    /// The field let go: nothing open, nothing completed.
    pub fn close(&mut self) {
        self.open = false;
        self.highlight = None;
        self.completion.clear();
        self.held = false;
    }

    /// A key in the field (`keyed`); `text` the field's text now, completion included.
    pub fn key(&mut self, key: Key, text: &str) -> Effect {
        let n = self.rows.len();
        match key {
            Key::Down | Key::Up => {
                if !self.open {
                    self.open = true;
                    self.highlight = None;
                    return Effect::None;
                }
                if n == 0 {
                    return Effect::None;
                }
                self.highlight = match (self.highlight, key) {
                    (None, Key::Down) => Some(0),
                    (None, _) => None,
                    (Some(i), Key::Down) => Some((i + 1).min(n - 1)),
                    (Some(0), _) => None,
                    (Some(i), _) => Some(i - 1),
                };
                Effect::None
            }
            Key::Escape => {
                if self.open || !self.completion.is_empty() {
                    self.open = false;
                    self.highlight = None;
                    self.completion.clear();
                    self.held = true;
                    Effect::Restore(self.typed.clone())
                } else {
                    Effect::Leave
                }
            }
            Key::Enter => {
                let chosen = self.highlight.filter(|i| self.open && *i < n);
                self.close();
                match chosen {
                    Some(i) => Effect::Open(i),
                    None => Effect::Go(text.to_string()),
                }
            }
            Key::ShiftDelete => match self.highlight.filter(|i| self.open && *i < n && self.rows[*i].forgettable()) {
                Some(i) => Effect::Forget(i),
                None => Effect::None,
            },
        }
    }
}

/// UTF-16 units of `text` as its bytes, for the marks the helper counts in JavaScript's units.
fn byte_at(text: &str, units: usize) -> usize {
    let mut seen = 0;
    for (at, c) in text.char_indices() {
        if seen >= units {
            return at;
        }
        seen += c.len_utf16();
    }
    text.len()
}

/// The marks as byte ranges of `text`, in order and inside it.
fn ranges(text: &str, marks: &[(usize, usize)]) -> Vec<Range<usize>> {
    marks.iter().map(|&(a, b)| byte_at(text, a)..byte_at(text, b.max(a))).filter(|r| r.start < r.end).collect()
}

/// Rows of the list: the menus' 33, the text at 15 as the field's.
const ROW: f32 = 36.;
const PAD: f32 = 4.5;

/// The list's height for `rows` rows, in the theme's sheet.
pub fn height(rows: usize, theme: &Theme) -> f32 {
    rows as f32 * ROW + 2. * (PAD + theme.menu_sheet.inset())
}

/// What the list's rows do, in the shell.
pub struct Hands {
    pub open: Rc<dyn Fn(usize, &mut App)>,
    pub forget: Rc<dyn Fn(usize, &mut App)>,
    pub hover: Rc<dyn Fn(Option<usize>, &mut App)>,
}

/// The list in its popover: rows as the shell has them, redrawn when they change.
pub struct Suggestions {
    pub rows: Vec<OmniRow>,
    pub highlight: Option<usize>,
    pub typed: String,
    pub icons: HashMap<String, ImageSource>,
    pub theme: Theme,
    pub width: f32,
    pub hands: Hands,
}

impl Render for Suggestions {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = self.theme.clone();
        let strong = HighlightStyle { font_weight: Some(FontWeight::SEMIBOLD), color: Some(theme.menu.text), ..Default::default() };
        let muted = theme.muted;
        let mut sheet = surface(&theme.menu_sheet, theme.corners)
            .w(px(self.width))
            .p(px(PAD + theme.menu_sheet.inset()))
            .flex()
            .flex_col()
            .typeset(Type::MENU, theme.font)
            .text_color(theme.menu.text);
        for (i, row) in self.rows.iter().enumerate() {
            let lit = self.highlight == Some(i);
            let glyph: gpui::AnyElement = match row {
                OmniRow::Search { past, .. } => icon(if *past { "cxClock" } else { "cxSearch" }).size(px(14.)).color(muted).into_any_element(),
                OmniRow::Page { favicon: Some(url), .. } if self.icons.contains_key(url) => img(self.icons[url].clone()).size(px(16.)).rounded(px(3.)).into_any_element(),
                OmniRow::Page { .. } => icon("globe").size(px(16.)).color(muted).into_any_element(),
            };
            let (words, hint): (gpui::AnyElement, Option<&'static str>) = match row {
                OmniRow::Page { title, display, title_marks, display_marks, tab_id, .. } => {
                    let title = StyledText::new(SharedString::from(title.clone())).with_highlights(ranges(title, title_marks).into_iter().map(|r| (r, strong)));
                    let shown = format!(" — {display}");
                    let offset = " — ".len();
                    let display = StyledText::new(SharedString::from(shown)).with_highlights(ranges(display, display_marks).into_iter().map(|r| (r.start + offset..r.end + offset, strong)));
                    (
                        div()
                            .flex()
                            .flex_1()
                            .min_w_0()
                            .overflow_hidden()
                            .whitespace_nowrap()
                            .child(div().flex_none().max_w(px(self.width * 0.55)).overflow_hidden().text_ellipsis().child(title))
                            .child(div().flex_1().min_w_0().overflow_hidden().text_ellipsis().text_color(muted).child(display))
                            .into_any_element(),
                        tab_id.as_ref().map(|_| cadrega_i18n::t("shell.panel.switchToTab")),
                    )
                }
                OmniRow::Search { query, marks, past } => (
                    div()
                        .flex_1()
                        .min_w_0()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .child(StyledText::new(SharedString::from(query.clone())).with_highlights(ranges(query, marks).into_iter().map(|r| (r, strong))))
                        .into_any_element(),
                    (!past && !self.typed.trim().is_empty()).then_some(cadrega_i18n::t("shell.panel.searchTheWeb")),
                ),
            };
            let forget = row.forgettable() && lit;
            let hands_open = self.hands.open.clone();
            let hands_hover = self.hands.hover.clone();
            let hands_forget = self.hands.forget.clone();
            sheet = sheet.child(
                div()
                    .id(i)
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(10.))
                    .h(px(ROW))
                    .pl(px(10.))
                    .pr(px(if forget { 4. } else { 12. }))
                    .rounded(px(8.))
                    .when(lit, |d| d.bg(theme.menu.hover))
                    .child(div().flex().flex_none().items_center().justify_center().w(px(18.)).child(glyph))
                    .child(words)
                    .when_some(hint, |d, hint| d.child(div().flex_none().ml(px(12.)).text_color(muted).child(hint)))
                    .when(forget, |d| {
                        d.child(
                            div()
                                .id(("forget", i))
                                .flex()
                                .flex_none()
                                .items_center()
                                .justify_center()
                                .size(px(28.))
                                .rounded(px(7.))
                                .text_color(muted)
                                .hover(|s| s.bg(theme.panel.go_hover))
                                .child(icon("close").size(px(10.)))
                                .on_mouse_up(MouseButton::Left, move |_, _, cx| {
                                    cx.stop_propagation();
                                    hands_forget(i, cx);
                                }),
                        )
                    })
                    .on_hover(cx.listener(move |list, hovered: &bool, _, cx| {
                        let next = if *hovered { Some(i) } else if list.highlight == Some(i) { None } else { list.highlight };
                        if next != list.highlight {
                            list.highlight = next;
                            hands_hover(next, cx);
                            cx.notify();
                        }
                    }))
                    .on_mouse_up(MouseButton::Left, move |_, _, cx| hands_open(i, cx)),
            );
        }
        sheet
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(url: &str) -> OmniRow {
        OmniRow::Page { url: url.into(), title: String::new(), display: url.into(), favicon: None, title_marks: vec![], display_marks: vec![], inline: false, tab_id: None }
    }

    #[test]
    fn late_answers_cannot_refill_a_dismissed_list_or_replace_the_next_query() {
        let mut o = Omnibox::default();
        o.edited("old", true);
        o.asked = 1;
        o.close();
        assert_eq!(o.answered(1, ".test".into(), vec![page("old")]), None);
        assert!(o.rows.is_empty() && o.completion.is_empty() && !o.open);
        o.edited("new", true);
        o.asked = 2;
        assert_eq!(o.answered(2, ".test".into(), vec![page("new")]), Some(".test".into()));
        assert_eq!(o.answered(1, ".stale".into(), vec![]), None);
        assert_eq!(o.rows.len(), 1);
        assert_eq!(o.completion, ".test");
    }

    #[test]
    fn a_completion_comes_with_typing_and_stays_away_after_a_deletion() {
        let mut o = Omnibox::default();
        o.edited("fa", true);
        o.asked = 1;
        assert_eq!(o.answered(1, "cebook.com".into(), vec![page("https://facebook.com/")]), Some("cebook.com".into()));
        // ⌫ took the selected completion: the field says it changed, not inserting.
        o.edited("fa", false);
        o.asked = 2;
        assert_eq!(o.answered(2, "cebook.com".into(), vec![]), None);
        // More typed brings it back; an older answer is not shown.
        o.edited("fac", true);
        o.asked = 3;
        assert_eq!(o.answered(2, "ebook.com".into(), vec![]), None);
        assert_eq!(o.answered(3, "ebook.com".into(), vec![]), Some("ebook.com".into()));
    }

    #[test]
    fn arrows_choose_enter_opens_or_goes_escape_restores_then_leaves() {
        let mut o = Omnibox::default();
        o.edited("fa", true);
        o.asked = 1;
        o.answered(1, "cebook.com".into(), vec![page("a"), page("b"), OmniRow::Search { query: "fa".into(), marks: vec![], past: false }]);
        assert_eq!(o.key(Key::Down, "facebook.com"), Effect::None);
        assert_eq!(o.key(Key::Down, "facebook.com"), Effect::None);
        assert_eq!(o.highlight, Some(1));
        assert_eq!(o.key(Key::ShiftDelete, "facebook.com"), Effect::Forget(1));
        o.key(Key::Up, "");
        o.key(Key::Up, "");
        assert_eq!(o.highlight, None);
        // The web search is not the history's: nothing to forget.
        o.highlight = Some(2);
        assert_eq!(o.key(Key::ShiftDelete, ""), Effect::None);
        assert_eq!(o.key(Key::Enter, "facebook.com"), Effect::Open(2));
        assert!(!o.open);
        o.edited("fa", true);
        o.asked = 2;
        o.answered(2, "cebook.com".into(), vec![page("a")]);
        assert_eq!(o.key(Key::Escape, "facebook.com"), Effect::Restore("fa".into()));
        assert_eq!((o.open, o.completion.as_str(), o.held), (false, "", true));
        assert_eq!(o.key(Key::Escape, "fa"), Effect::Leave);
        o.edited("fa", true);
        assert_eq!(o.key(Key::Enter, "facebook.com"), Effect::Go("facebook.com".into()));
    }

    #[test]
    fn marks_count_in_utf16_units_and_land_on_bytes() {
        assert_eq!(ranges("Città di prova", &[(0, 5)]), vec![0..6]);
        assert_eq!(ranges("a😀b", &[(1, 3), (3, 4)]), vec![1..5, 5..6]);
        assert_eq!(ranges("abc", &[(2, 9), (3, 3)]), vec![2..3]);
    }

    #[test]
    fn rows_read_as_the_helper_writes_them() {
        let rows: Vec<OmniRow> = serde_json::from_str(
            r#"[{"kind":"page","url":"https://www.facebook.com/","title":"Facebook","display":"facebook.com","titleMarks":[[0,2]],"displayMarks":[[0,2]],"inline":true},
               {"kind":"page","url":"https://fastweb.it/","title":"Fastweb","display":"fastweb.it","titleMarks":[],"displayMarks":[[0,2]],"tabId":"t2"},
               {"kind":"search","query":"face recognition","marks":[[0,2]],"past":true},
               {"kind":"search","query":"fa","marks":[]}]"#,
        )
        .unwrap();
        assert!(matches!(&rows[0], OmniRow::Page { inline: true, .. }));
        assert!(matches!(&rows[1], OmniRow::Page { tab_id: Some(t), .. } if t == "t2"));
        assert!(rows[2].forgettable() && !rows[3].forgettable());
    }
}
