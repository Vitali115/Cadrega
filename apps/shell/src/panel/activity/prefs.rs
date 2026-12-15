//! The Riepilogo's layout, the person's for every chat: the order of the sections under the
//! project (which stays at the top) and those hidden, kept in `riepilogo-layout.json` in the
//! shell's data folder. Read whole at each card's opening; written whole and renamed into place
//! at each change, so a crash mid-write leaves the last one. A file missing, unreadable or of
//! another shape is the card's own order with nothing hidden; a name no section has is passed
//! over, a section the file does not name comes at its place in the card's own order.
use super::data::Section;
use crate::panel::menu::Row;
use crate::shell::Shell;
use gpui::{Context, Window};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub const FILE: &str = "riepilogo-layout.json";

#[derive(Clone, Debug, PartialEq)]
pub struct SectionPrefs {
    /// Every section, once each, in the person's order.
    pub order: Vec<Section>,
    pub hidden: HashSet<Section>,
}

impl Default for SectionPrefs {
    fn default() -> Self {
        Self { order: Section::ALL.to_vec(), hidden: HashSet::new() }
    }
}

impl SectionPrefs {
    /// What a saved layout says, as far as it can be read.
    pub fn from_json(text: &str) -> Self {
        let Ok(value) = serde_json::from_str::<Value>(text) else { return Self::default() };
        let names = |key: &str| value[key].as_array().into_iter().flatten().filter_map(Value::as_str).filter_map(Section::from_key).collect::<Vec<_>>();
        let mut order: Vec<Section> = Vec::new();
        for section in names("order") {
            if !order.contains(&section) {
                order.push(section);
            }
        }
        // A section the file does not name (one added since) goes after the one before it in
        // the card's own order, or first.
        for (i, section) in Section::ALL.into_iter().enumerate() {
            if order.contains(&section) {
                continue;
            }
            let at = Section::ALL[..i].iter().rev().find_map(|before| order.iter().position(|s| s == before)).map_or(0, |p| p + 1);
            order.insert(at, section);
        }
        Self { order, hidden: names("hidden").into_iter().collect() }
    }

    pub fn to_json(&self) -> String {
        let hidden: Vec<&str> = self.order.iter().filter(|s| self.hidden.contains(s)).map(|s| s.key()).collect();
        let value = json!({ "version": 1, "order": self.order.iter().map(|s| s.key()).collect::<Vec<_>>(), "hidden": hidden });
        serde_json::to_string_pretty(&value).unwrap_or_default()
    }

    pub fn load(path: &Path) -> Self {
        std::fs::read_to_string(path).map(|text| Self::from_json(&text)).unwrap_or_default()
    }

    /// Written whole and renamed into place.
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let temporary = path.with_extension("json.tmp");
        std::fs::create_dir_all(path.parent().unwrap_or(Path::new(".")))?;
        std::fs::write(&temporary, self.to_json())?;
        std::fs::rename(&temporary, path)
    }

    /// The file this Mac keeps it in; none in the checks, which never write the person's.
    pub fn path() -> Option<PathBuf> {
        if cfg!(test) { None } else { crate::core::data_dir().map(|data| data.join(FILE)) }
    }

    /// The sections shown, in order.
    pub fn visible(&self) -> Vec<Section> {
        self.order.iter().copied().filter(|s| !self.hidden.contains(s)).collect()
    }

    pub fn is_hidden(&self, section: Section) -> bool {
        self.hidden.contains(&section)
    }

    pub fn all_hidden(&self) -> bool {
        self.order.iter().all(|s| self.hidden.contains(s))
    }

    pub fn toggle(&mut self, section: Section) {
        if !self.hidden.remove(&section) {
            self.hidden.insert(section);
        }
    }

    /// A section dropped at `slot` among those drawn (`shown`, in their order; `shown.len()`
    /// is after the last): placed before the one at that slot, or right after the last. A drop
    /// where it stands changes nothing. True if the order changed.
    pub fn drop_at(&mut self, section: Section, shown: &[Section], slot: usize) -> bool {
        if !self.order.contains(&section) || slot > shown.len() {
            return false;
        }
        if shown.get(slot) == Some(&section) || slot.checked_sub(1).and_then(|i| shown.get(i)) == Some(&section) {
            return false;
        }
        let before = self.order.clone();
        self.order.retain(|s| *s != section);
        match shown.get(slot) {
            Some(target) => {
                let at = self.order.iter().position(|s| s == target).unwrap_or(self.order.len());
                self.order.insert(at, section);
            }
            None => {
                let at = shown.iter().rev().find(|s| **s != section).and_then(|last| self.order.iter().position(|s| s == last)).map_or(self.order.len(), |p| p + 1);
                self.order.insert(at, section);
            }
        }
        self.order != before
    }
}

/// Where a section dragged at `y` would drop: how many of the drawn sections' middles are above
/// it (each section's top and bottom, in order).
pub fn slot_at(y: f32, blocks: &[(f32, f32)]) -> usize {
    blocks.iter().filter(|(top, bottom)| (top + bottom) / 2. < y).count()
}

/// How far the pointer goes before a press on a section's title is a drag (a shorter move is
/// still the press that folds it).
pub const DRAG_THRESHOLD: f32 = 5.;

/// The press on a section's title that may become a drag: past the rule and within the title.
pub fn in_title(y: f32, top: f32) -> bool {
    y >= top && y < top + super::card::TITLE_TOP + super::card::grid::ROW
}

/// The project's menu of sections (`Act::Sections`).
const SECTIONS_MENU: &str = "sections";

impl Shell {
    /// «Personalizza sezioni»: each section with its check while shown, and «Ripristina
    /// predefiniti». A choice changes the card at once and is kept for every chat.
    pub(crate) fn summary_sections_menu(&mut self, at: [f32; 4], closed_by_press: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        if closed_by_press.as_deref() == Some(SECTIONS_MENU) {
            return;
        }
        let Some(view) = self.panel.summary.native.as_ref().map(|n| n.view.clone()) else { return };
        let Some(anchor) = self.summary_anchor(at) else { return };
        let prefs = view.read(cx).prefs().clone();
        let mut rows: Vec<Row> = prefs
            .order
            .iter()
            .map(|section| {
                let (view, section) = (view.clone(), *section);
                Row::item(section.title(), (!prefs.is_hidden(section)).then_some("check"), false, move |cx| {
                    view.update(cx, |v, cx| v.toggle_section_by_person(section, cx));
                })
            })
            .collect();
        let reset = view.clone();
        rows.push(Row::Separator);
        rows.push(Row::item(cadrega_i18n::t("shell.panel.restoreDefaults"), None, prefs == SectionPrefs::default(), move |cx| {
            reset.update(cx, |v, cx| v.reset_sections_by_person(cx));
        }));
        self.open_panel_menu(anchor, 248., false, rows, window, cx);
        self.summary_menu_opened(SECTIONS_MENU.into());
    }
}
