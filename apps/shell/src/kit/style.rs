//! Styles (docs/stili.md) as the shell reads them: the document the core keeps, and what it
//! puts on the window. A port of `packages/contracts/src/styles.ts`, from `styleMaterials` to
//! `styleSheet`, kept close to its shape so the two can be read side by side; tests hold it
//! to the TypeScript's own output (`data/theme-fixtures.json`).
//!
//! The result is what the stylesheets read: `--s-*` custom properties as CSS text. Only
//! what differs from Flat is set, so Flat sets nothing and every value falls back to the
//! stylesheet's own; the theme (`theme.rs`) evaluates those fallbacks the same way.
use super::css::{Mode, js_number, mirror_style};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::LazyLock;

/// One colour, or a vertical gradient of two or three.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct StylePaint {
    pub top: String,
    pub middle: Option<String>,
    /// Where the middle colour sits, in percent.
    pub at: Option<f64>,
    pub bottom: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Material {
    pub fill: StylePaint,
    /// The rim: one colour is a plain edge, a gradient catches the light.
    pub edge: Option<StylePaint>,
    /// The highlight along the lit edge, 0 to 0.5.
    pub light: f64,
    /// The shadow inside a surface pressed into another, 0 to 1.
    pub shade: f64,
    /// How strong the shadow under a raised surface is, 0 to 1.5.
    pub drop: f64,
    /// What is written on it, when the material decides (the pearl).
    pub ink: Option<String>,
}

macro_rules! ids {
    ($(#[$doc:meta])* $name:ident { $($variant:ident = $text:literal),* $(,)? }) => {
        $(#[$doc])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize)]
        pub enum $name { $(#[serde(rename = $text)] $variant),* }
        impl $name {
            pub const ALL: &[$name] = &[$($name::$variant),*];
            pub fn name(self) -> &'static str { match self { $($name::$variant => $text),* } }
        }
    };
}

ids!(
    /// What surfaces are made of.
    MaterialId { Sheet = "sheet", Well = "well", Raised = "raised", Pearl = "pearl", Line = "line", Frame = "frame", Page = "page" }
);
ids!(
    /// The kinds of thing the app draws: changing one changes every member.
    FamilyId {
        Panel = "panel", Chip = "chip", Card = "card", Tab = "tab", Field = "field",
        Selected = "selected", Button = "button", Primary = "primary", Divider = "divider", Frame = "frame",
    }
);
ids!(
    /// The components that can leave their family.
    ComponentId {
        Composer = "composer", Floating = "floating", Environment = "environment", Picker = "picker", Run = "run",
        Address = "address", Toolbar = "toolbar", Sidebar = "sidebar", Tabbar = "tabbar", Message = "message",
        Events = "events", Turn = "turn", Approval = "approval", Code = "code", Menu = "menu", Dialog = "dialog",
        Search = "search",
    }
);

impl ComponentId {
    pub fn family(self) -> FamilyId {
        use ComponentId::*;
        match self {
            Composer | Floating | Environment | Picker | Menu | Dialog | Search => FamilyId::Panel,
            Run | Address | Code => FamilyId::Field,
            Toolbar => FamilyId::Button,
            Sidebar | Tabbar => FamilyId::Frame,
            Message | Events | Turn | Approval => FamilyId::Card,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Family {
    pub material: MaterialId,
    /// How far above what is under it: 0 flat, 5 a menu.
    pub elevation: usize,
    /// Corner radius in px for every member; none keeps each member's own.
    pub radius: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct ExceptionLight {
    pub fill: Option<StylePaint>,
    pub edge: Option<StylePaint>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Exception {
    pub material: Option<MaterialId>,
    pub elevation: Option<usize>,
    pub radius: Option<f64>,
    pub fill: Option<StylePaint>,
    pub edge: Option<StylePaint>,
    pub light: Option<ExceptionLight>,
}

/// The choices that are not colours (styles/shapes.css).
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Shapes {
    /// The model and the permission: two controls, or one pill with a groove.
    pub run: Run,
    /// The corners: a plain arc, or the squircle's softer one.
    pub corners: Corners,
    #[serde(default)]
    pub selection: Selection,
    #[serde(default)]
    pub views: Views,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Run {
    Separate,
    Joined,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Corners {
    Round,
    Squircle,
}
/// The chosen row: filled by its family, Flat's faint veil whatever the materials, or a
/// line of light on its edge.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Selection {
    #[default]
    Fill,
    Veil,
    Line,
}
/// Projects and Activity: a pill that slides, or two words.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Views {
    #[default]
    Pill,
    Titles,
}

/// The light behind the Bots.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct BotLight {
    pub light: f64,
    pub blur: f64,
    pub colour: f64,
}
const BOT_LIGHT: BotLight = BotLight { light: 0.15, blur: 30., colour: 1.45 };
impl Default for BotLight {
    fn default() -> Self {
        BOT_LIGHT
    }
}

/// A style as the core keeps it (`styleDocSchema`); who made it and when are not read here.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleDoc {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// The dark mode's materials; the light mode is derived from them unless `light` says otherwise.
    pub materials: BTreeMap<MaterialId, Material>,
    #[serde(default)]
    pub light: BTreeMap<MaterialId, Material>,
    pub families: BTreeMap<FamilyId, Family>,
    #[serde(default)]
    pub exceptions: BTreeMap<ComponentId, Exception>,
    pub shapes: Shapes,
    #[serde(default)]
    pub bot_light: BotLight,
}

/// The styles that ship with the app (contracts `CERTIFIED_STYLES`), as
/// scripts/shell/theme-fixtures.mjs writes them from the TypeScript.
const CERTIFIED: &str = include_str!("data/certified-styles.json");

impl StyleDoc {
    pub fn certified() -> Vec<StyleDoc> {
        serde_json::from_str(CERTIFIED).expect("data/certified-styles.json")
    }
    pub fn certified_one(id: &str) -> Option<StyleDoc> {
        Self::certified().into_iter().find(|s| s.id == id)
    }
    pub fn fume() -> &'static StyleDoc {
        static FUME: LazyLock<StyleDoc> = LazyLock::new(|| StyleDoc::certified_one("fume").expect("Fumé is certified"));
        &FUME
    }
    /// Flat: the app as it was drawn before styles, the values the stylesheets carry.
    pub fn flat() -> &'static StyleDoc {
        static FLAT: LazyLock<StyleDoc> = LazyLock::new(|| StyleDoc::certified_one("flat").expect("Flat is certified"));
        &FLAT
    }
}

// ── Colour arithmetic ───────────────────────────────────────────────────────────

fn channels(hex: &str) -> [f64; 3] {
    [1, 3, 5].map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0) as f64)
}
fn pair(n: f64) -> String {
    format!("{:02x}", (n + 0.5).floor().clamp(0., 255.) as u8)
}
/// A shade lighter or darker, for hovers.
fn lift(hex: &str, by: f64) -> String {
    let [r, g, b] = channels(hex);
    format!("#{}{}{}{}", pair(r + by), pair(g + by), pair(b + by), hex.get(7..).unwrap_or(""))
}

fn map_paint(paint: &StylePaint, f: impl Fn(&str) -> String) -> StylePaint {
    StylePaint { top: f(&paint.top), middle: paint.middle.as_deref().map(&f), at: paint.at, bottom: paint.bottom.as_deref().map(&f) }
}

/// The light mode of a style that does not state one.
fn derived_light(materials: &BTreeMap<MaterialId, Material>) -> BTreeMap<MaterialId, Material> {
    materials
        .iter()
        .map(|(id, m)| {
            let mut out = m.clone();
            out.fill = map_paint(&m.fill, mirror_style);
            out.edge = m.edge.as_ref().map(|e| map_paint(e, mirror_style));
            out.ink = m.ink.as_deref().map(mirror_style);
            (*id, out)
        })
        .collect()
}

/// A style's materials in one mode.
pub fn style_materials(doc: &StyleDoc, mode: Mode) -> BTreeMap<MaterialId, Material> {
    match mode {
        Mode::Dark => doc.materials.clone(),
        Mode::Light => {
            let mut out = derived_light(&doc.materials);
            out.extend(doc.light.iter().map(|(k, v)| (*k, v.clone())));
            out
        }
    }
}

// ── From values to CSS ──────────────────────────────────────────────────────────

fn is_gradient(paint: &StylePaint) -> bool {
    paint.middle.is_some() || paint.bottom.is_some()
}
fn paint_image(paint: &StylePaint) -> String {
    let mut stops = vec![format!("{} 0%", paint.top)];
    if let Some(middle) = &paint.middle {
        stops.push(format!("{middle} {}%", js_number(paint.at.unwrap_or(50.))));
    }
    if let Some(bottom) = &paint.bottom {
        stops.push(format!("{bottom} 100%"));
    }
    if stops.len() == 1 {
        stops.push(format!("{} 100%", paint.top));
    }
    format!("linear-gradient(180deg,{})", stops.join(","))
}
fn paint_css(paint: &StylePaint) -> String {
    if is_gradient(paint) { paint_image(paint) } else { paint.top.clone() }
}
fn pearl_css(paint: &StylePaint) -> String {
    if !is_gradient(paint) {
        return paint.top.clone();
    }
    let middle = paint.middle.as_ref().unwrap_or(&paint.top);
    let bottom = paint.bottom.as_ref().or(paint.middle.as_ref()).unwrap();
    format!("radial-gradient(120% 120% at 32% 22%,{} 0%,{middle} {}%,{bottom} 100%)", paint.top, js_number(paint.at.unwrap_or(45.)))
}
fn black(a: f64) -> String {
    format!("rgba(0,0,0,{})", js_number(a))
}
fn white(a: f64) -> String {
    format!("rgba(255,255,255,{})", js_number(a))
}

/// The shadow under a surface, at each height: one offset for the air, one for the contact.
const ELEVATIONS: [&[[f64; 5]]; 6] = [
    &[],
    &[[0., 4., 10., -6., 0.8]],
    &[[0., 6., 14., -9., 0.8], [0., 1., 2., -1., 0.4]],
    &[[0., 8., 18., -10., 0.8], [0., 2., 4., -2., 0.44]],
    &[[0., 12., 30., -16., 0.8], [0., 2., 6., -3., 0.53]],
    &[[0., 18., 40., -18., 0.93], [0., 3., 8., -3., 0.53]],
];
/// Not `none`: stylesheets list this token next to other shadows, and `none` would void the list.
pub const NO_SHADOW: &str = "0 0 transparent";

fn shadow_css(id: MaterialId, m: &Material, height: usize) -> String {
    let mut parts = Vec::new();
    // A surface pressed in catches the light on its lower edge, one raised on its upper.
    match id {
        MaterialId::Well => {
            if m.shade != 0. {
                parts.push(format!("inset 0 1px 2px {}", black(m.shade)));
            }
            if m.light != 0. {
                parts.push(format!("inset 0 -1px 0 {}", white(m.light)));
            }
        }
        MaterialId::Pearl => {
            if m.shade != 0. {
                parts.push(format!("inset 0 -1px 1px {}", black(m.shade)));
            }
        }
        _ => {
            if m.light != 0. {
                parts.push(format!("inset 0 1px 0 {}", white(m.light)));
            }
            if m.shade != 0. {
                parts.push(format!("inset 0 1px 2px {}", black(m.shade)));
            }
        }
    }
    if m.drop != 0. {
        let levels: &[[f64; 5]] = match id {
            MaterialId::Raised => &[[0., 1., 1., 0., 0.4]],
            MaterialId::Pearl => &[[0., 3., 8., -3., 0.667]],
            _ => ELEVATIONS[height.min(5)],
        };
        for [x, y, blur, spread, a] in levels {
            parts.push(format!("{} {}px {}px {}px {}", js_number(*x), js_number(*y), js_number(*blur), js_number(*spread), black(a * m.drop)));
        }
    }
    if parts.is_empty() { NO_SHADOW.into() } else { parts.join(",") }
}

fn solid(paint: &StylePaint) -> String {
    paint.middle.clone().unwrap_or_else(|| paint.top.clone())
}

/// Everything one surface needs, by the field names the stylesheets read.
fn surface(id: MaterialId, m: &Material, height: usize) -> BTreeMap<String, String> {
    let rimmed = m.edge.as_ref().is_some_and(is_gradient);
    let draw = |fill: &StylePaint| {
        if id == MaterialId::Pearl {
            pearl_css(fill)
        } else if rimmed {
            format!("{} padding-box,{} border-box", paint_image(fill), paint_image(m.edge.as_ref().unwrap()))
        } else {
            paint_css(fill)
        }
    };
    let edge = match &m.edge {
        Some(e) if !rimmed => e.top.clone(),
        _ => "transparent".into(),
    };
    let shadow = shadow_css(id, m, height);
    let mut out = BTreeMap::new();
    let mut put = |k: &str, v: String| {
        out.insert(k.to_string(), v);
    };
    put("bg", draw(&m.fill));
    put("bg-hover", draw(&map_paint(&m.fill, |h| lift(h, 6.))));
    put("border", format!("{}px solid {edge}", if m.edge.is_some() { 1 } else { 0 }));
    put("edge", edge.clone());
    put("focus", if m.edge.is_none() || rimmed { "transparent".into() } else { lift(&m.edge.as_ref().unwrap().top, 6.) });
    // One colour for what cannot take a gradient: a cover over what scrolls, a footer.
    put("solid", solid(&m.fill));
    // The same shadow, for a member that draws its rim as a ring.
    put(
        "ringed",
        match &m.edge {
            Some(e) if !rimmed => format!("{}0 0 0 1px {}", if shadow == NO_SHADOW { String::new() } else { format!("{shadow},") }, e.top),
            _ => shadow.clone(),
        },
    );
    put("shadow", shadow);
    if let Some(ink) = &m.ink {
        put("ink", ink.clone());
    }
    // Glass paints its own fill: the rim alone, for it to keep (styles/shapes.css).
    if rimmed {
        put("rim", paint_image(m.edge.as_ref().unwrap()));
    }
    out
}

/// The existing tokens other stylesheets read: they follow the materials, in one solid colour.
fn aliases(materials: &BTreeMap<MaterialId, Material>) -> BTreeMap<String, String> {
    let (sheet, line, page, frame) = (&materials[&MaterialId::Sheet], &materials[&MaterialId::Line], &materials[&MaterialId::Page], &materials[&MaterialId::Frame]);
    let fill = solid(&sheet.fill);
    let edge = sheet.edge.as_ref().map(solid).unwrap_or_else(|| fill.clone());
    [
        ("--raised", fill.clone()),
        ("--tool-fill", fill.clone()),
        ("--tool-fill-hover", lift(&fill, 12.)),
        ("--tool-edge", edge.clone()),
        ("--border-strong", edge.clone()),
        ("--act-bg-base", fill.clone()),
        ("--act-edge-base", edge.clone()),
        ("--bp-elev", fill.clone()),
        ("--bp-ring", edge),
        ("--glass-menu-tint", fill),
        ("--tool-rule", line.fill.top.clone()),
        ("--act-rule-base", line.fill.top.clone()),
        ("--bg", page.fill.top.clone()),
        ("--s-page-solid", page.fill.top.clone()),
        ("--cadrega-surface-timeline", page.fill.top.clone()),
        ("--sidebar", solid(&frame.fill)),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v))
    .collect()
}

fn family_rules(doc: &StyleDoc, mode: Mode) -> BTreeMap<FamilyId, BTreeMap<String, String>> {
    let materials = style_materials(doc, mode);
    doc.families
        .iter()
        .map(|(id, spec)| {
            let mut rule = surface(spec.material, &materials[&spec.material], spec.elevation);
            if let Some(r) = spec.radius {
                rule.insert("radius".into(), format!("{}px", js_number(r)));
            }
            (*id, rule)
        })
        .collect()
}

fn divider_vars(m: &Material) -> BTreeMap<String, String> {
    let lit = |f: &dyn Fn(String) -> String| if m.light != 0. { f(white(m.light)) } else { "none".into() };
    [
        ("--s-divider-color", solid(&m.fill)),
        ("--s-divider-light", lit(&|w| format!("0 1px 0 {w}"))),
        ("--s-divider-light-side", lit(&|w| format!("1px 0 0 {w}"))),
        ("--s-divider-inset", lit(&|w| format!("inset 0 1px 0 {w}"))),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v))
    .collect()
}

/// An exception's own colour in one mode: the light theme's if it states one, else the dark one mirrored.
fn exception_paint(exception: &Exception, edge: bool, mode: Mode) -> Option<StylePaint> {
    let dark = if edge { &exception.edge } else { &exception.fill };
    match mode {
        Mode::Dark => dark.clone(),
        Mode::Light => {
            let light = exception.light.as_ref().and_then(|l| if edge { l.edge.clone() } else { l.fill.clone() });
            light.or_else(|| dark.as_ref().map(|d| map_paint(d, mirror_style)))
        }
    }
}

fn exception_rule(doc: &StyleDoc, mode: Mode, id: ComponentId) -> Option<BTreeMap<String, String>> {
    let exception = doc.exceptions.get(&id)?;
    let materials = style_materials(doc, mode);
    let family = &doc.families[&id.family()];
    let name = exception.material.unwrap_or(family.material);
    let mut m = materials[&name].clone();
    if let Some(fill) = exception_paint(exception, false, mode) {
        m.fill = fill;
    }
    if let Some(edge) = exception_paint(exception, true, mode) {
        m.edge = Some(edge);
    }
    Some(surface(name, &m, exception.elevation.unwrap_or(family.elevation)))
}

/// A component's surface `up` steps higher than its family (or its exception) places it, by the
/// field names the stylesheets read: a sent card between chats is one step above a received
/// one (worklog/cards.rs). None when the style leaves the component as Flat has it.
pub fn component_raised(doc: &StyleDoc, mode: Mode, id: ComponentId, up: usize) -> Option<BTreeMap<String, String>> {
    let own = |doc: &StyleDoc| {
        let materials = style_materials(doc, mode);
        let family = &doc.families[&id.family()];
        let exception = doc.exceptions.get(&id);
        let name = exception.and_then(|e| e.material).unwrap_or(family.material);
        let mut m = materials[&name].clone();
        if let Some(e) = exception {
            if let Some(fill) = exception_paint(e, false, mode) {
                m.fill = fill;
            }
            if let Some(edge) = exception_paint(e, true, mode) {
                m.edge = Some(edge);
            }
        }
        surface(name, &m, exception.and_then(|e| e.elevation).unwrap_or(family.elevation) + up)
    };
    let rule = own(doc);
    (rule != own(StyleDoc::flat())).then_some(rule)
}

/// A material's surface at a height, by the field names the stylesheets read (a card's inner
/// sheet is the `raised` material); None when it is Flat's.
pub fn material_at(doc: &StyleDoc, mode: Mode, id: MaterialId, height: usize) -> Option<BTreeMap<String, String>> {
    let rule = surface(id, &style_materials(doc, mode)[&id], height);
    (rule != surface(id, &style_materials(StyleDoc::flat(), mode)[&id], height)).then_some(rule)
}

/// A style's custom properties in one mode (`resolveStyle`): only those that differ from
/// Flat. A family that differs in anything sets all of its properties.
pub fn resolve_style(doc: &StyleDoc, mode: Mode) -> BTreeMap<String, String> {
    let flat_doc = StyleDoc::flat();
    let mut vars = BTreeMap::new();
    let flat = family_rules(flat_doc, mode);
    let now = family_rules(doc, mode);
    let materials = style_materials(doc, mode);
    for id in FamilyId::ALL {
        if *id == FamilyId::Selected && doc.shapes.selection == Selection::Veil {
            continue;
        }
        if now[id] == flat[id] {
            continue;
        }
        for (key, value) in &now[id] {
            vars.insert(format!("--s-{}-{key}", id.name()), value.clone());
        }
        if *id == FamilyId::Divider {
            vars.extend(divider_vars(&materials[&doc.families[&FamilyId::Divider].material]));
        }
    }
    let flat_aliases = aliases(&style_materials(flat_doc, mode));
    for (key, value) in aliases(&materials) {
        if flat_aliases.get(&key) != Some(&value) {
            vars.insert(key, value);
        }
    }
    for id in ComponentId::ALL {
        let Some(own) = exception_rule(doc, mode, *id) else { continue };
        let inherited = &now[&id.family()];
        for (key, value) in own {
            if inherited.get(&key) != Some(&value) {
                vars.insert(format!("--s-{}-{key}", id.name()), value);
            }
        }
        if let Some(r) = doc.exceptions[id].radius {
            vars.insert(format!("--s-{}-radius", id.name()), format!("{}px", js_number(r)));
        }
    }
    let shapes = &doc.shapes;
    if shapes.run == Run::Joined {
        vars.insert("--s-run".into(), "joined".into());
    }
    if shapes.corners == Corners::Squircle {
        vars.insert("--s-corners".into(), "squircle".into());
    }
    if shapes.selection == Selection::Line {
        vars.insert("--s-selection".into(), "line".into());
    }
    if shapes.views == Views::Titles {
        vars.insert("--s-views".into(), "titles".into());
    }
    if doc.bot_light.light != BOT_LIGHT.light {
        vars.insert("--s-bot-light".into(), js_number(doc.bot_light.light));
    }
    if doc.bot_light.blur != BOT_LIGHT.blur {
        vars.insert("--s-bot-blur".into(), format!("{}px", js_number(doc.bot_light.blur)));
    }
    if doc.bot_light.colour != BOT_LIGHT.colour {
        vars.insert("--s-bot-colour".into(), js_number(doc.bot_light.colour));
    }
    vars
}

/// What the light mode has for a property only the dark mode sets, so nothing leaks across
/// (`lightValue`); None for `initial`, which leaves the property unset.
fn light_value(doc: &StyleDoc, key: &str, dark: &BTreeMap<String, String>) -> Option<String> {
    if let Some(same) = dark.get(key)
        && ["--s-run", "--s-corners", "--s-selection", "--s-views", "--s-bot-"].iter().any(|p| key.starts_with(p))
    {
        return Some(same.clone());
    }
    let owned = key.strip_prefix("--s-").and_then(|k| k.split_once('-')).filter(|(o, _)| o.chars().all(|c| c.is_ascii_lowercase()));
    let Some((owner, field)) = owned else {
        return aliases(&style_materials(doc, Mode::Light)).remove(key);
    };
    if owner == "divider"
        && let Some(v) = divider_vars(&style_materials(doc, Mode::Light)[&doc.families[&FamilyId::Divider].material]).remove(key)
    {
        return Some(v);
    }
    let rule = match FamilyId::ALL.iter().find(|f| f.name() == owner) {
        Some(family) => family_rules(doc, Mode::Light).remove(family),
        None => ComponentId::ALL.iter().find(|c| c.name() == owner).and_then(|c| exception_rule(doc, Mode::Light, *c)),
    };
    rule.and_then(|mut r| r.remove(field))
}

/// The custom properties the style's sheet sets on the window in one mode (`styleSheet`):
/// the dark block, or the light block with what only the dark one names. A property left
/// at `initial` is not set at all, so its fallback applies.
pub fn sheet_vars(doc: &StyleDoc, mode: Mode) -> BTreeMap<String, String> {
    let mut vars = resolve_style(doc, mode);
    if mode == Mode::Light {
        let dark = resolve_style(doc, Mode::Dark);
        for key in dark.keys() {
            if !vars.contains_key(key)
                && let Some(value) = light_value(doc, key, &dark)
            {
                vars.insert(key.clone(), value);
            }
        }
    }
    vars
}
