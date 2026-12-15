//! Styles (docs/stili.md), mirrored from packages/contracts/src/styles.ts: materials, the
//! families made of them, the components that leave their family, and the shapes. The web
//! turns a style into CSS custom properties; the shell draws its own chrome, so it needs the
//! colours themselves: `StyleDoc::materials` for a mode (the light one is derived from the
//! dark one unless the style states it) and `StyleDoc::component_material` for what one
//! component is painted with. Both are ports of the TypeScript, checked against it in
//! tests/contracts.rs.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Mode {
    Dark,
    Light,
}

/// One colour, or a vertical gradient of two or three. Colours are `#rrggbb` or `#rrggbbaa`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Paint {
    pub top: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub middle: Option<String>,
    /// Where the middle colour sits, in percent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bottom: Option<String>,
}

impl Paint {
    pub fn is_gradient(&self) -> bool {
        self.middle.is_some() || self.bottom.is_some()
    }

    /// The one colour for what cannot take a gradient (the stylesheets' `solid`).
    pub fn solid(&self) -> &str {
        self.middle.as_deref().unwrap_or(&self.top)
    }

    fn map(&self, f: impl Fn(&str) -> String) -> Paint {
        Paint { top: f(&self.top), middle: self.middle.as_deref().map(&f), at: self.at, bottom: self.bottom.as_deref().map(&f) }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StyleMaterial {
    pub fill: Paint,
    /// The rim: one colour is a plain edge, a gradient catches the light. None: no rim.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<Paint>,
    /// The highlight along the lit edge, 0 to 0.5.
    pub light: f64,
    /// The shadow inside a surface pressed into another, 0 to 1.
    pub shade: f64,
    /// How strong the shadow under a raised surface is, 0 to 1.5.
    pub drop: f64,
    /// What is written on it, when the material decides (the pearl).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MaterialId {
    /// What floats: composer, panels, menus, cards.
    Sheet,
    /// What is pressed into the sheet: fields, what is chosen.
    Well,
    /// What stands out and is pressed: the +, the browser's buttons.
    Raised,
    /// The main action: send, stop, the slider.
    Pearl,
    /// The lines that divide.
    Line,
    /// What frames: the sidebar, the toolbars.
    Frame,
    /// The chat's background, always one colour.
    Page,
}

impl MaterialId {
    pub const ALL: [MaterialId; 7] =
        [MaterialId::Sheet, MaterialId::Well, MaterialId::Raised, MaterialId::Pearl, MaterialId::Line, MaterialId::Frame, MaterialId::Page];
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StyleMaterials {
    pub sheet: StyleMaterial,
    pub well: StyleMaterial,
    pub raised: StyleMaterial,
    pub pearl: StyleMaterial,
    pub line: StyleMaterial,
    pub frame: StyleMaterial,
    pub page: StyleMaterial,
}

impl StyleMaterials {
    pub fn get(&self, id: MaterialId) -> &StyleMaterial {
        match id {
            MaterialId::Sheet => &self.sheet,
            MaterialId::Well => &self.well,
            MaterialId::Raised => &self.raised,
            MaterialId::Pearl => &self.pearl,
            MaterialId::Line => &self.line,
            MaterialId::Frame => &self.frame,
            MaterialId::Page => &self.page,
        }
    }

    fn get_mut(&mut self, id: MaterialId) -> &mut StyleMaterial {
        match id {
            MaterialId::Sheet => &mut self.sheet,
            MaterialId::Well => &mut self.well,
            MaterialId::Raised => &mut self.raised,
            MaterialId::Pearl => &mut self.pearl,
            MaterialId::Line => &mut self.line,
            MaterialId::Frame => &mut self.frame,
            MaterialId::Page => &mut self.page,
        }
    }
}

/// The light mode's materials a style states; the others are derived from the dark ones.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct LightMaterials {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheet: Option<StyleMaterial>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub well: Option<StyleMaterial>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raised: Option<StyleMaterial>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pearl: Option<StyleMaterial>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<StyleMaterial>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<StyleMaterial>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<StyleMaterial>,
}

impl LightMaterials {
    pub fn get(&self, id: MaterialId) -> Option<&StyleMaterial> {
        match id {
            MaterialId::Sheet => self.sheet.as_ref(),
            MaterialId::Well => self.well.as_ref(),
            MaterialId::Raised => self.raised.as_ref(),
            MaterialId::Pearl => self.pearl.as_ref(),
            MaterialId::Line => self.line.as_ref(),
            MaterialId::Frame => self.frame.as_ref(),
            MaterialId::Page => self.page.as_ref(),
        }
    }
}

/// The kinds of thing the app draws: changing one changes it everywhere it appears.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FamilyId {
    Panel,
    Chip,
    Card,
    Tab,
    Field,
    Selected,
    Button,
    Primary,
    Divider,
    Frame,
}

impl FamilyId {
    pub const ALL: [FamilyId; 10] = [
        FamilyId::Panel,
        FamilyId::Chip,
        FamilyId::Card,
        FamilyId::Tab,
        FamilyId::Field,
        FamilyId::Selected,
        FamilyId::Button,
        FamilyId::Primary,
        FamilyId::Divider,
        FamilyId::Frame,
    ];
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StyleFamily {
    pub material: MaterialId,
    /// How far above what is under it: 0 flat, 5 a menu.
    pub elevation: u8,
    /// Corner radius in px for every member; none keeps each member's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StyleFamilies {
    pub panel: StyleFamily,
    pub chip: StyleFamily,
    pub card: StyleFamily,
    pub tab: StyleFamily,
    pub field: StyleFamily,
    pub selected: StyleFamily,
    pub button: StyleFamily,
    pub primary: StyleFamily,
    pub divider: StyleFamily,
    pub frame: StyleFamily,
}

impl StyleFamilies {
    pub fn get(&self, id: FamilyId) -> &StyleFamily {
        match id {
            FamilyId::Panel => &self.panel,
            FamilyId::Chip => &self.chip,
            FamilyId::Card => &self.card,
            FamilyId::Tab => &self.tab,
            FamilyId::Field => &self.field,
            FamilyId::Selected => &self.selected,
            FamilyId::Button => &self.button,
            FamilyId::Primary => &self.primary,
            FamilyId::Divider => &self.divider,
            FamilyId::Frame => &self.frame,
        }
    }
}

/// The components that can leave their family (`STYLE_COMPONENTS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StyleComponent {
    Composer,
    Floating,
    Environment,
    Picker,
    Run,
    Address,
    Toolbar,
    Sidebar,
    Tabbar,
    Message,
    Events,
    Turn,
    Approval,
    Code,
    Menu,
    Dialog,
    Search,
}

impl StyleComponent {
    pub const ALL: [StyleComponent; 17] = [
        StyleComponent::Composer,
        StyleComponent::Floating,
        StyleComponent::Environment,
        StyleComponent::Picker,
        StyleComponent::Run,
        StyleComponent::Address,
        StyleComponent::Toolbar,
        StyleComponent::Sidebar,
        StyleComponent::Tabbar,
        StyleComponent::Message,
        StyleComponent::Events,
        StyleComponent::Turn,
        StyleComponent::Approval,
        StyleComponent::Code,
        StyleComponent::Menu,
        StyleComponent::Dialog,
        StyleComponent::Search,
    ];

    /// The family it belongs to unless its exception says otherwise.
    pub fn family(self) -> FamilyId {
        use StyleComponent::*;
        match self {
            Composer | Floating | Environment | Picker | Menu | Dialog | Search => FamilyId::Panel,
            Run | Address | Code => FamilyId::Field,
            Toolbar => FamilyId::Button,
            Sidebar | Tabbar => FamilyId::Frame,
            Message | Events | Turn | Approval => FamilyId::Card,
        }
    }
}

/// A component's own look: another material, height or radius, or its own colours.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct StyleException {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub material: Option<MaterialId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elevation: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<Paint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<Paint>,
    /// The same in the light theme, where mirroring would turn a gradient upside down.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light: Option<ExceptionLight>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ExceptionLight {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<Paint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<Paint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaintSlot {
    Fill,
    Edge,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StyleShapes {
    pub run: RunShape,
    pub corners: Corners,
    #[serde(default)]
    pub selection: SelectionShape,
    #[serde(default)]
    pub views: ViewsShape,
}

/// The model and the permission: two controls, or one pill with a groove.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunShape {
    Separate,
    Joined,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Corners {
    Round,
    Squircle,
}

/// The chosen row: filled by its family, Flat's faint veil, or a line of light on its edge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SelectionShape {
    #[default]
    Fill,
    Veil,
    Line,
}

/// Projects and Activity: a pill that slides, or two words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewsShape {
    #[default]
    Pill,
    Titles,
}

/// The light behind the Bots: their faces small, stretched, blurred and faded.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BotLight {
    /// 0 to 1; 0 is none.
    pub light: f64,
    /// How far it spreads, in px.
    pub blur: f64,
    /// How saturated, 1 to 2.6.
    pub colour: f64,
}

impl Default for BotLight {
    fn default() -> Self {
        BotLight { light: 0.15, blur: 30., colour: 1.45 }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum StyleAuthor {
    Person,
    Agent {
        #[serde(rename = "conversationId", default, skip_serializing_if = "Option::is_none")]
        conversation_id: Option<String>,
    },
    Cadrega,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StyleKind {
    /// Ships with the app; nobody can change it.
    Certified,
    /// A copy of another, with every version of itself.
    Custom,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleDoc {
    pub format: u32,
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: StyleKind,
    /// The style it was copied from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub based_on: Option<String>,
    pub revision: u64,
    pub created_at: f64,
    pub updated_at: f64,
    pub updated_by: StyleAuthor,
    /// The dark mode's materials.
    pub materials: StyleMaterials,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light: Option<LightMaterials>,
    pub families: StyleFamilies,
    pub exceptions: BTreeMap<StyleComponent, StyleException>,
    pub shapes: StyleShapes,
    #[serde(default)]
    pub bot_light: BotLight,
}

impl StyleDoc {
    /// The materials in a mode: in light, those the style states, the others mirrored from dark.
    pub fn materials(&self, mode: Mode) -> StyleMaterials {
        let mut out = self.materials.clone();
        if mode == Mode::Dark {
            return out;
        }
        for id in MaterialId::ALL {
            let derived = out.get_mut(id);
            *derived = match self.light.as_ref().and_then(|light| light.get(id)) {
                Some(stated) => stated.clone(),
                None => StyleMaterial {
                    fill: derived.fill.map(mirror),
                    edge: derived.edge.as_ref().map(|edge| edge.map(mirror)),
                    ink: derived.ink.as_deref().map(mirror),
                    ..derived.clone()
                },
            };
        }
        out
    }

    /// A component's own colour in a mode: the light theme's if it states one, else the dark one mirrored.
    pub fn exception_paint(&self, component: StyleComponent, slot: PaintSlot, mode: Mode) -> Option<Paint> {
        let exception = self.exceptions.get(&component)?;
        let pick = |fill: &Option<Paint>, edge: &Option<Paint>| if slot == PaintSlot::Fill { fill.clone() } else { edge.clone() };
        let dark = pick(&exception.fill, &exception.edge);
        match mode {
            Mode::Dark => dark,
            Mode::Light => exception.light.as_ref().and_then(|light| pick(&light.fill, &light.edge)).or_else(|| dark.map(|paint| paint.map(mirror))),
        }
    }

    /// What a family is painted with in a mode.
    pub fn family_material(&self, family: FamilyId, mode: Mode) -> StyleMaterial {
        self.materials(mode).get(self.families.get(family).material).clone()
    }

    /// What a component is painted with in a mode: its family's material, or the one its
    /// exception names, under the exception's own colours.
    pub fn component_material(&self, component: StyleComponent, mode: Mode) -> StyleMaterial {
        let family = self.families.get(component.family());
        let name = self.exceptions.get(&component).and_then(|e| e.material).unwrap_or(family.material);
        let mut material = self.materials(mode).get(name).clone();
        if let Some(fill) = self.exception_paint(component, PaintSlot::Fill, mode) {
            material.fill = fill;
        }
        if let Some(edge) = self.exception_paint(component, PaintSlot::Edge, mode) {
            material.edge = Some(edge);
        }
        material
    }

    /// How high a component sits: its exception's elevation, or its family's.
    pub fn component_elevation(&self, component: StyleComponent) -> u8 {
        self.exceptions.get(&component).and_then(|e| e.elevation).unwrap_or(self.families.get(component.family()).elevation)
    }
}

/// A style as `style.list` names it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: StyleKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub based_on: Option<String>,
    pub revision: u64,
    pub updated_at: f64,
    pub updated_by: StyleAuthor,
}

/// `style.list`: certified styles first, then custom ones, newest first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleList {
    /// The style in use.
    pub active: String,
    /// The Bots' light, whatever the style.
    pub bot_light: bool,
    pub styles: Vec<StyleSummary>,
}

/// `#rrggbb` or `#rrggbbaa` as `0xRRGGBBAA`, what `gpui::rgba` takes.
pub fn hex_rgba(hex: &str) -> Option<u32> {
    let digits = hex.strip_prefix('#')?;
    if !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    match digits.len() {
        6 => u32::from_str_radix(digits, 16).ok().map(|rgb| (rgb << 8) | 0xff),
        8 => u32::from_str_radix(digits, 16).ok(),
        _ => None,
    }
}

// The light theme's rule (scripts/generate-light-theme.mjs, styles.ts): lightness mirrored,
// hue kept, the lightest a little lighter still. Written as the TypeScript does it, operation
// for operation, so both round alike.
fn channels(hex: &str) -> [f64; 3] {
    let byte = |i: usize| hex.get(i..i + 2).and_then(|pair| u8::from_str_radix(pair, 16).ok()).unwrap_or(0) as f64;
    [byte(1), byte(3), byte(5)]
}

fn hsl([r, g, b]: [f64; 3]) -> [f64; 3] {
    let (x, y, z) = (r / 255., g / 255., b / 255.);
    let max = x.max(y).max(z);
    let min = x.min(y).min(z);
    let l = (max + min) / 2.;
    if max == min {
        return [0., 0., l];
    }
    let d = max - min;
    let s = if l > 0.5 { d / (2. - max - min) } else { d / (max + min) };
    let h = if max == x {
        (y - z) / d + if y < z { 6. } else { 0. }
    } else if max == y {
        (z - x) / d + 2.
    } else {
        (x - y) / d + 4.
    };
    [h / 6., s, l]
}

fn rgb(h: f64, s: f64, l: f64) -> [f64; 3] {
    if s == 0. {
        return [l * 255., l * 255., l * 255.];
    }
    let q = if l < 0.5 { l * (1. + s) } else { l + s - l * s };
    let p = 2. * l - q;
    let hue = |t: f64| {
        let t = (t + 1.) % 1.;
        if t < 1. / 6. {
            p + (q - p) * 6. * t
        } else if t < 1. / 2. {
            q
        } else if t < 2. / 3. {
            p + (q - p) * (2. / 3. - t) * 6.
        } else {
            p
        }
    };
    [hue(h + 1. / 3.) * 255., hue(h) * 255., hue(h - 1. / 3.) * 255.]
}

fn mirror(hex: &str) -> String {
    let [h, s, l] = hsl(channels(hex));
    let mut next = 1. - l;
    next = (next + 0.055 * ((next - 0.6) / 0.15).clamp(0., 1.)).min(1.);
    let mut out = String::from("#");
    for channel in rgb(h, s, next) {
        out.push_str(&format!("{:02x}", channel.round().clamp(0., 255.) as u8));
    }
    out.push_str(hex.get(7..).unwrap_or_default());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mirror_turns_dark_greys_light_and_keeps_alpha() {
        // Flat's page, as styleMaterials(flat, "light") gives it.
        assert_eq!(mirror("#141414"), "#f9f9f9");
        assert_eq!(mirror("#0000004d"), "#ffffff4d");
        assert_eq!(hex_rgba("#339cff"), Some(0x339cffff));
        assert_eq!(hex_rgba("#0000004d"), Some(0x0000004d));
        assert_eq!(hex_rgba("339cff"), None);
    }
}
