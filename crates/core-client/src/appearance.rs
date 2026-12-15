//! Settings › Appearance, mirrored from `appearanceSchema` (packages/contracts/src/index.ts):
//! the theme, the glass of each region, the font and the chrome's own colours. As the
//! workspace, it round-trips: zod's defaults, and unknown fields kept in `extra`.
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Appearance {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default)]
    pub theme: Theme,
    #[serde(default = "Glass::off")]
    pub sidebar: Glass,
    #[serde(default = "Glass::off")]
    pub center: Glass,
    #[serde(default = "Glass::off")]
    pub panels: Glass,
    /// Menus, popovers and dialogs: a tint over the blurred app beneath them.
    #[serde(default = "Glass::menus")]
    pub menus: Glass,
    #[serde(default)]
    pub font: UiFont,
    #[serde(default)]
    pub themes: ChromeThemes,
    /// Leading glyphs on timeline rows.
    #[serde(default)]
    pub timeline_icons: bool,
    /// A new chat's title written by a small model at its first message (docs/sidebar.md, «Il
    /// titolo»); absent is on. Only the core reads it; kept here so a save carries it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_titles: Option<bool>,
    /// Who writes those titles (`titleWriterSchema`): read only by the core, kept as it came.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_writer: Option<Value>,
    #[serde(default)]
    pub canvas_toolbar: CanvasToolbar,
    /// ⌘ pressed twice opens the Panoramica (docs/moveset.md).
    #[serde(default = "yes")]
    pub double_command: bool,
    /// What two fingers sideways walk: the sidebar's list as it shows, or the active chats
    /// only, as before 2026-11-03 (Settings › Moveset; docs/shell.md, "The moveset's order").
    #[serde(default)]
    pub moveset_walk: MovesetWalk,
    /// How alive the Panoramica keeps the side chats at work (Settings › Moveset; docs/shell.md,
    /// "The side chats in the Panoramica").
    #[serde(default)]
    pub panoramica: Panoramica,
    #[serde(default)]
    pub transcript_view: TranscriptView,
    /// Chats whose view was picked from their own menu, oldest first: past 300 the oldest
    /// choices go (cadrega_transcript::views). In the order of the JSON, as JavaScript reads it.
    #[serde(default)]
    pub transcript_views: IndexMap<String, TranscriptView>,
    /// Where a turn's plan shows (`planPlacement`): in the chat, or in the chat's Riepilogo
    /// while it is pinned open (docs/piano-di-turno.md).
    #[serde(default)]
    pub plan_placement: PlanPlacement,
    /// Providers as the picker and Settings list them, by instance id.
    #[serde(default)]
    pub providers: ProviderOrder,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for Appearance {
    fn default() -> Self {
        Appearance {
            language: None,
            theme: Theme::Dark,
            sidebar: Glass::off(),
            center: Glass::off(),
            panels: Glass::off(),
            menus: Glass::menus(),
            font: UiFont::Inter,
            themes: ChromeThemes::default(),
            timeline_icons: false,
            auto_titles: None,
            title_writer: None,
            canvas_toolbar: CanvasToolbar::Fancy,
            double_command: true,
            moveset_walk: MovesetWalk::Sidebar,
            panoramica: Panoramica::default(),
            transcript_view: TranscriptView::Reasoning,
            transcript_views: IndexMap::new(),
            plan_placement: PlanPlacement::Chat,
            providers: ProviderOrder::default(),
            extra: Map::new(),
        }
    }
}

impl Appearance {
    /// Dark or light, given what the system is now.
    pub fn is_dark(&self, system_dark: bool) -> bool {
        match self.theme {
            Theme::System => system_dark,
            Theme::Dark => true,
            Theme::Light => false,
        }
    }

    /// The chrome's colours in that mode.
    pub fn chrome(&self, dark: bool) -> &ChromeTheme {
        if dark { &self.themes.dark } else { &self.themes.light }
    }
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    System,
    Light,
    #[default]
    Dark,
}

/// One glass surface: whether the window's blur shows through, and how much (0 to 100).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Glass {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "Glass::intensity")]
    pub intensity: f64,
}

impl Glass {
    fn intensity() -> f64 {
        40.
    }
    fn off() -> Glass {
        Glass { enabled: false, intensity: 40. }
    }
    fn menus() -> Glass {
        Glass { enabled: true, intensity: 50. }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UiFont {
    /// Bundled.
    #[default]
    Inter,
    /// The Mac's own, SF Pro.
    System,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChromeThemes {
    #[serde(default = "ChromeTheme::dark")]
    pub dark: ChromeTheme,
    #[serde(default = "ChromeTheme::light")]
    pub light: ChromeTheme,
}

impl Default for ChromeThemes {
    fn default() -> Self {
        ChromeThemes { dark: ChromeTheme::dark(), light: ChromeTheme::light() }
    }
}

/// One mode's colours, as Codex keeps them: every grey of the interface sits between
/// `surface` and `ink`, how far apart by `contrast`; the blues take `accent`. `#rrggbb`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChromeTheme {
    /// The preset it started from ("custom" once a colour is changed by hand).
    #[serde(default = "ChromeTheme::preset")]
    pub preset: String,
    pub accent: String,
    pub surface: String,
    pub ink: String,
    #[serde(default = "ChromeTheme::contrast")]
    pub contrast: f64,
}

impl ChromeTheme {
    fn preset() -> String {
        "cadrega".into()
    }
    fn contrast() -> f64 {
        50.
    }
    /// First-run dark theme (`CADREGA_DARK_PRO`).
    pub fn dark() -> ChromeTheme {
        ChromeTheme { preset: "cadrega-dark-pro".into(), accent: "#339cff".into(), surface: "#0a0a0a".into(), ink: "#dedede".into(), contrast: 50. }
    }
    pub fn light() -> ChromeTheme {
        ChromeTheme { preset: "cadrega".into(), accent: "#339cff".into(), surface: "#f9f9f9".into(), ink: "#212121".into(), contrast: 50. }
    }
}

/// The Panoramica's quality (packages/contracts `panoramicaSchema`): how many side chats at
/// work stay alive at once, how many times a second each is drawn again, and how many
/// drawings a second all of them may take together. Read leniently: a number out of its
/// bounds is brought back into them where it is used.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Panoramica {
    #[serde(default)]
    pub preset: PanoramicaPreset,
    #[serde(default = "Panoramica::max_live")]
    pub live: f64,
    #[serde(default = "Panoramica::max_rate")]
    pub rate: f64,
    #[serde(default = "Panoramica::max_budget")]
    pub budget: f64,
}

/// The preset the Panoramica's numbers started from; `Custom` once one is changed by hand.
/// The numbers are what holds: the preset only says which card Settings shows chosen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PanoramicaPreset {
    Still,
    Light,
    Balanced,
    Fluid,
    #[default]
    Max,
    Custom,
}

impl Panoramica {
    fn max_live() -> f64 {
        16.
    }
    fn max_rate() -> f64 {
        30.
    }
    fn max_budget() -> f64 {
        120.
    }
}

impl Default for Panoramica {
    fn default() -> Self {
        Panoramica { preset: PanoramicaPreset::Max, live: Self::max_live(), rate: Self::max_rate(), budget: Self::max_budget() }
    }
}

/// What two fingers sideways (and ⌃⌘← ⌃⌘→) walk in the native shell.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MovesetWalk {
    /// Every chat the sidebar lists, in its order; in Projects, project by project.
    #[default]
    Sidebar,
    /// The active chats only: Richiede input, In corso, Completate, the Bots at work.
    Active,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CanvasToolbar {
    #[default]
    Fancy,
    Simple,
}

/// Where a turn's plan shows (`planPlacementSchema`): the chat by default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlanPlacement {
    #[default]
    Chat,
    Panel,
}

/// How chats open (docs/transcript-view.md).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptView {
    Compact,
    #[default]
    Reasoning,
    Detailed,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ProviderOrder {
    #[serde(default)]
    pub order: Vec<String>,
    /// Each account's colour preset.
    #[serde(default)]
    pub colors: BTreeMap<String, String>,
    #[serde(default)]
    pub hidden: Vec<String>,
    /// The sub-agents' marks in shades of their account's colour (Settings › Providers):
    /// kept when the shell writes the appearance back, or a ⌃O would switch it off.
    #[serde(default, rename = "subagentTint")]
    pub subagent_tint: bool,
}

#[test]
fn language_round_trips_without_adding_a_field_to_legacy_appearance() {
    let legacy: Appearance = serde_json::from_str("{}").unwrap();
    assert!(serde_json::to_value(legacy).unwrap().get("language").is_none());
    for code in ["system", "en", "it", "zh-CN"] {
        let doc = serde_json::json!({"language": code});
        let read: Appearance = serde_json::from_value(doc).unwrap();
        assert_eq!(read.language.as_deref(), Some(code));
        assert_eq!(serde_json::to_value(read).unwrap()["language"], code);
    }
}
