//! The stylesheets' arithmetic, kept in their own terms: colours and values are CSS text
//! until the theme turns them into GPUI's types. Three pieces of the renderer live here,
//! ported line for line so they can be tested against it (`theme_fixtures` below):
//!
//! - the light theme's mirror (`scripts/generate-light-theme.mjs`), which derives every
//!   light colour of the stylesheets from its dark one;
//! - the colour themes of Settings › Appearance (`apps/renderer/src/chromeTheme.ts`), which
//!   repaint every grey between a surface and an ink, and the blues in the accent;
//! - reading what those produce: colours, vertical gradients, shadows, borders.
use gpui::{Hsla, Rgba};

/// Light or dark: the stylesheets and the styles keep one set of colours for each.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Dark,
    Light,
}

// ── Colours as text ─────────────────────────────────────────────────────────────

/// The three channels and the alpha of `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`.
pub fn hex(text: &str) -> Option<([u8; 3], f32)> {
    let digits = text.strip_prefix('#')?;
    if !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let full: String = match digits.len() {
        3 | 4 => digits.chars().flat_map(|c| [c, c]).collect(),
        6 | 8 => digits.to_string(),
        _ => return None,
    };
    let byte = |i: usize| u8::from_str_radix(&full[i..i + 2], 16).ok();
    let alpha = if full.len() == 8 { byte(6)? as f32 / 255. } else { 1. };
    Some(([byte(0)?, byte(2)?, byte(4)?], alpha))
}

pub fn to_hex(rgb: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2])
}

/// A number as JavaScript writes it after `+n.toFixed(3)`: no trailing zeros.
pub fn js_number(n: f64) -> String {
    let text = format!("{n:.3}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    if text == "-0" { "0".into() } else { text.into() }
}

/// Any colour the stylesheets write, as GPUI's.
pub fn color(text: &str) -> Option<Hsla> {
    let text = text.trim();
    let rgba = |r: f32, g: f32, b: f32, a: f32| Hsla::from(Rgba { r: r / 255., g: g / 255., b: b / 255., a });
    match text {
        "transparent" => return Some(Hsla::transparent_black()),
        "white" => return Some(rgba(255., 255., 255., 1.)),
        "black" => return Some(rgba(0., 0., 0., 1.)),
        _ => {}
    }
    if let Some(([r, g, b], a)) = hex(text) {
        return Some(rgba(r as f32, g as f32, b as f32, a));
    }
    let (_, inner) = text.split_once('(')?;
    let inner = inner.strip_suffix(')')?;
    let parts: Vec<&str> = inner.split(|c: char| c == ',' || c == '/' || c.is_whitespace()).filter(|s| !s.is_empty()).collect();
    let channel = |i: usize| parts.get(i).and_then(|p| p.parse::<f32>().ok());
    let alpha = match parts.get(3) {
        Some(p) if p.ends_with('%') => p.trim_end_matches('%').parse::<f32>().ok()? / 100.,
        Some(p) => p.parse().ok()?,
        None => 1.,
    };
    Some(rgba(channel(0)?, channel(1)?, channel(2)?, alpha))
}

// ── The light theme's mirror ────────────────────────────────────────────────────

fn to_hsl([r, g, b]: [f64; 3]) -> [f64; 3] {
    let (r, g, b) = (r / 255., g / 255., b / 255.);
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let l = (max + min) / 2.;
    if max == min {
        return [0., 0., l];
    }
    let d = max - min;
    let s = if l > 0.5 { d / (2. - max - min) } else { d / (max + min) };
    let h = if max == r {
        (g - b) / d + if g < b { 6. } else { 0. }
    } else if max == g {
        (b - r) / d + 2.
    } else {
        (r - g) / d + 4.
    };
    [h / 6., s, l]
}

fn from_hsl(h: f64, s: f64, l: f64) -> [f64; 3] {
    if s == 0. {
        return [l * 255.; 3];
    }
    let q = if l < 0.5 { l * (1. + s) } else { l + s - l * s };
    let p = 2. * l - q;
    let hue = |t: f64| {
        let t = (t + 1.) % 1.;
        if t < 1. / 6. {
            p + (q - p) * 6. * t
        } else if t < 0.5 {
            q
        } else if t < 2. / 3. {
            p + (q - p) * (2. / 3. - t) * 6.
        } else {
            p
        }
    };
    [hue(h + 1. / 3.) * 255., hue(h) * 255., hue(h - 1. / 3.) * 255.]
}

/// JavaScript's `Math.round`: halves go up, not away from zero.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn byte(x: f64) -> u8 {
    js_round(x).clamp(0., 255.) as u8
}

/// The light theme's rule for one colour (generate-light-theme.mjs `mirror`): lightness
/// mirrored, the former dark surfaces lifted towards white, pastel accents given weight.
pub fn mirror_sheet_rgb(rgb: [u8; 3]) -> [u8; 3] {
    let [h, s, l] = to_hsl(rgb.map(f64::from));
    let mut next = 1. - l;
    next = (next + 0.055 * ((next - 0.6) / 0.15).clamp(0., 1.)).clamp(0., 1.);
    if s > 0.25 && next > 0.45 && next < 0.8 {
        next -= 0.08;
    }
    from_hsl(h, s, next).map(|v| js_round(v) as u8)
}

/// The same rule as the styles keep it (styles.ts `mirror`): without the pastel step.
pub fn mirror_style(text: &str) -> String {
    let Some((rgb, _)) = hex(text) else { return text.into() };
    let [h, s, l] = to_hsl(rgb.map(f64::from));
    let mut next = 1. - l;
    next = (next + 0.055 * ((next - 0.6) / 0.15).clamp(0., 1.)).min(1.);
    format!("{}{}", to_hex(from_hsl(h, s, next).map(byte)), &text[7.min(text.len())..])
}

/// One declaration's value in the light theme (generate-light-theme.mjs `convert`).
/// Shadows and scrims, translucent near-black, stay as they are.
pub fn mirror_sheet(value: &str, property: &str) -> String {
    let shadow = property.contains("shadow");
    let keep = |rgb: [u8; 3], alpha: f32| rgb.iter().max().copied().unwrap_or(0) < 12 && (alpha < 1. || shadow);
    rewrite(value, |literal| match literal {
        Literal::Hex { rgb, alpha, suffix } => (!keep(rgb, alpha)).then(|| format!("{}{suffix}", to_hex(mirror_sheet_rgb(rgb)))),
        Literal::Rgb { rgb, alpha, alpha_text } => (!keep(rgb, alpha)).then(|| {
            let [r, g, b] = mirror_sheet_rgb(rgb);
            match alpha_text {
                Some(a) => format!("rgb({r} {g} {b} / {a})"),
                None => format!("rgb({r} {g} {b})"),
            }
        }),
        Literal::Word(_) => None,
    })
}

// ── Colour literals in a value ──────────────────────────────────────────────────

enum Literal<'a> {
    /// `suffix` is the alpha's two digits, of the expanded form for `#rgba`.
    Hex { rgb: [u8; 3], alpha: f32, suffix: String },
    Rgb { rgb: [u8; 3], alpha: f32, alpha_text: Option<&'a str> },
    Word([u8; 3]),
}

fn is_word(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_'
}

/// Every colour literal in `value` replaced by what `f` makes of it (None keeps it), found
/// as chromeTheme.ts's COLOUR expression finds them: hex, rgb()/rgba(), white and black.
fn rewrite(value: &str, mut f: impl FnMut(Literal) -> Option<String>) -> String {
    let bytes = value.as_bytes();
    let mut out = String::with_capacity(value.len());
    let mut i = 0;
    while i < bytes.len() {
        let rest = &value[i..];
        let before_ok = i == 0 || !(is_word(bytes[i - 1]) || bytes[i - 1] == b'-');
        if bytes[i] == b'#' {
            let run = rest[1..].bytes().take_while(u8::is_ascii_hexdigit).count();
            let after = bytes.get(i + 1 + run).copied();
            if (3..=8).contains(&run) && !after.is_some_and(is_word) {
                let literal = &rest[..1 + run];
                let replaced = if matches!(run, 3 | 4 | 6 | 8) {
                    let (rgb, alpha) = hex(literal).unwrap();
                    let suffix = match run {
                        8 => literal[7..].to_string(),
                        4 => literal[4..].repeat(2),
                        _ => String::new(),
                    };
                    f(Literal::Hex { rgb, alpha, suffix })
                } else {
                    None
                };
                out.push_str(replaced.as_deref().unwrap_or(literal));
                i += 1 + run;
                continue;
            }
        } else if rest.starts_with("rgb") {
            if let Some((len, rgb, alpha, alpha_text)) = rgb_function(rest) {
                let literal = &rest[..len];
                out.push_str(f(Literal::Rgb { rgb, alpha, alpha_text }).as_deref().unwrap_or(literal));
                i += len;
                continue;
            }
        } else if before_ok && (rest.starts_with("white") || rest.starts_with("black")) {
            let after = bytes.get(i + 5).copied();
            if !after.is_some_and(|c| is_word(c) || c == b'-') {
                let rgb = if rest.starts_with("white") { [255; 3] } else { [0; 3] };
                out.push_str(f(Literal::Word(rgb)).as_deref().unwrap_or(&rest[..5]));
                i += 5;
                continue;
            }
        }
        let c = rest.chars().next().unwrap();
        out.push(c);
        i += c.len_utf8();
    }
    out
}

/// `rgb(…)` or `rgba(…)` at the start of `text`, as COLOUR reads it: three numbers split by
/// spaces or commas, an optional alpha after a comma or slash. Channels are kept as the
/// expression keeps them (`Number("12.5")`), then made bytes.
fn rgb_function(text: &str) -> Option<(usize, [u8; 3], f32, Option<&str>)> {
    let open = if text.starts_with("rgba(") { 5 } else if text.starts_with("rgb(") { 4 } else { return None };
    let close = open + text[open..].find(')')?;
    let parts: Vec<&str> = text[open..close].split([',', ' ', '/']).filter(|s| !s.is_empty()).collect();
    if parts.len() < 3 || parts.len() > 4 {
        return None;
    }
    let alpha_text = parts.get(3).copied();
    let mut rgb = [0u8; 3];
    for (slot, part) in rgb.iter_mut().zip(&parts[..3]) {
        if !part.bytes().all(|c| c.is_ascii_digit() || c == b'.') {
            return None;
        }
        *slot = part.parse::<f64>().ok()?.round().clamp(0., 255.) as u8;
    }
    let alpha = match alpha_text {
        Some(a) if a.ends_with('%') => a.trim_end_matches('%').parse::<f32>().ok()? / 100.,
        Some(a) => a.parse().ok()?,
        None => 1.,
    };
    Some((close + 1, rgb, alpha, alpha_text))
}

// ── Colour themes (chromeTheme.ts) ──────────────────────────────────────────────

/// One mode's colours in Settings › Appearance: a surface, the ink written on it, an accent,
/// and how far apart the surfaces sit.
#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct ChromeTheme {
    #[serde(default = "cadrega_preset")]
    pub preset: String,
    pub accent: String,
    pub surface: String,
    pub ink: String,
    #[serde(default = "fifty")]
    pub contrast: f64,
}
fn cadrega_preset() -> String {
    "cadrega".into()
}
fn fifty() -> f64 {
    50.
}

impl ChromeTheme {
    /// Cadrega's own (contracts `CADREGA_THEMES`): with these nothing is repainted.
    pub fn cadrega(mode: Mode) -> Self {
        let (surface, ink) = match mode {
            Mode::Dark => ("#141414", "#dedede"),
            Mode::Light => ("#f9f9f9", "#212121"),
        };
        Self { preset: "cadrega".into(), accent: "#339cff".into(), surface: surface.into(), ink: ink.into(), contrast: 50. }
    }
}

type Lab = [f64; 3];

fn to_linear(c: f64) -> f64 {
    let c = c / 255.;
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}
fn to_byte(c: f64) -> u8 {
    let v = if c <= 0.0031308 { 12.92 * c } else { 1.055 * c.cbrt().powf(3. / 2.4) - 0.055 };
    js_round(v.clamp(0., 1.) * 255.) as u8
}
fn oklab(rgb: [u8; 3]) -> Lab {
    let [r, g, b] = rgb.map(|c| to_linear(c as f64));
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ]
}
fn srgb([l_, a, b]: Lab) -> [u8; 3] {
    let l = (l_ + 0.3963377774 * a + 0.2158037573 * b).powi(3);
    let m = (l_ - 0.1055613458 * a - 0.0638541728 * b).powi(3);
    let s = (l_ - 0.0894841775 * a - 1.291485548 * b).powi(3);
    [
        to_byte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        to_byte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        to_byte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    ]
}
fn chroma(c: Lab) -> f64 {
    c[1].hypot(c[2])
}
fn hue(c: Lab) -> f64 {
    c[2].atan2(c[1])
}

/// How one mode's colours move from Cadrega's own to a theme's.
#[derive(Clone, Debug)]
pub struct Mapping {
    from: [Lab; 3],
    to: [Lab; 3],
    /// Contrast as a factor on the surfaces' distance from the surface: 50 → 1.
    k: f64,
}

impl Mapping {
    /// None when the theme is Cadrega's own, which paints the stylesheets as written.
    pub fn new(mode: Mode, theme: &ChromeTheme) -> Option<Self> {
        let base = ChromeTheme::cadrega(mode);
        let same = |a: &str, b: &str| a.eq_ignore_ascii_case(b);
        if same(&theme.accent, &base.accent) && same(&theme.surface, &base.surface) && same(&theme.ink, &base.ink) && theme.contrast == base.contrast {
            return None;
        }
        let lab = |t: &ChromeTheme| [&t.surface, &t.ink, &t.accent].map(|c| oklab(hex(c).map(|(rgb, _)| rgb).unwrap_or([0; 3])));
        Some(Self { from: lab(&base), to: lab(theme), k: 0.5 + theme.contrast / 100. })
    }

    /// The colour in the theme, or None when it keeps its own.
    fn remap(&self, rgb: [u8; 3], alpha: f32, shadow: bool) -> Option<[u8; 3]> {
        let c = oklab(rgb);
        let [surface, ink, accent] = self.from;
        if chroma(c) < 0.035 {
            // Shadows and scrims are darkness, not a surface.
            if *rgb.iter().max().unwrap() < 14 && (alpha < 1. || shadow) {
                return None;
            }
            let t = stretch((c[0] - surface[0]) / (ink[0] - surface[0]), self.k);
            let [s, i, _] = self.to;
            return Some(srgb([s[0] + t * (i[0] - s[0]), s[1] + t * (i[1] - s[1]), s[2] + t * (i[2] - s[2])]));
        }
        let mut dh = (hue(c) - hue(accent)).abs();
        if dh > std::f64::consts::PI {
            dh = 2. * std::f64::consts::PI - dh;
        }
        if chroma(c) > 0.06 && dh < 32. / 180. * std::f64::consts::PI {
            let to = self.to[2];
            let l = c[0] + to[0] - accent[0];
            let ch = chroma(c) * chroma(to) / chroma(accent);
            let h = hue(to);
            return Some(srgb([l, ch * h.cos(), ch * h.sin()]));
        }
        None
    }
}

/// Spreads the surfaces (raised, hover, borders) without moving the ink.
fn stretch(t: f64, k: f64) -> f64 {
    const KNEE: f64 = 0.4;
    if k == 1. || t >= 1. {
        t
    } else if t <= KNEE {
        t * k
    } else {
        KNEE * k + (t - KNEE) * (1. - KNEE * k) / (1. - KNEE)
    }
}

/// Every colour literal of a declaration's value in the theme (chromeTheme.ts `themeValue`).
pub fn theme_value(value: &str, property: &str, mapping: &Mapping) -> String {
    let shadow = property.contains("shadow");
    rewrite(value, |literal| match literal {
        Literal::Hex { rgb, alpha, suffix } => mapping.remap(rgb, alpha, shadow).map(|next| format!("{}{suffix}", to_hex(next))),
        Literal::Rgb { rgb, alpha, alpha_text } => mapping.remap(rgb, alpha, shadow).map(|[r, g, b]| match alpha_text {
            Some(a) => format!("rgb({r} {g} {b} / {a})"),
            None => to_hex([r, g, b]),
        }),
        Literal::Word(rgb) => mapping.remap(rgb, 1., shadow).map(to_hex),
    })
}

// ── Values ──────────────────────────────────────────────────────────────────────

/// What fills a surface: one colour, or a vertical gradient of stops from top (0) to bottom (1).
#[derive(Clone, Debug, PartialEq)]
pub enum Paint {
    Solid(Hsla),
    Vertical(Vec<(Hsla, f32)>),
}

impl Paint {
    /// One colour for what cannot take a gradient, as the styles pick it: the middle stop.
    pub fn solid(&self) -> Hsla {
        match self {
            Paint::Solid(c) => *c,
            Paint::Vertical(stops) => stops.get(stops.len() / 2).map_or(Hsla::transparent_black(), |s| s.0),
        }
    }

    /// The colour `t` of the way down what it fills (0 its top, 1 its bottom): a gradient's,
    /// between the stops round it.
    pub fn at(&self, t: f32) -> Hsla {
        let Paint::Vertical(stops) = self else { return self.solid() };
        let t = t.clamp(0., 1.);
        let Some(&(first, from)) = stops.first() else { return Hsla::transparent_black() };
        if t <= from {
            return first;
        }
        for pair in stops.windows(2) {
            let ((a, at), (b, bt)) = (pair[0], pair[1]);
            if t <= bt {
                let k = if bt > at { (t - at) / (bt - at) } else { 1. };
                let (a, b) = (a.to_rgb(), b.to_rgb());
                let mix = |x: f32, y: f32| x + (y - x) * k;
                return Rgba { r: mix(a.r, b.r), g: mix(a.g, b.g), b: mix(a.b, b.b), a: mix(a.a, b.a) }.into();
            }
        }
        stops.last().map_or(first, |s| s.0)
    }
}

/// Splits on the commas that are not inside brackets.
pub fn top_level(value: &str, separator: char) -> Vec<&str> {
    let mut out = Vec::new();
    let (mut depth, mut start) = (0i32, 0);
    for (i, c) in value.char_indices() {
        match c {
            '(' => depth += 1,
            ')' => depth -= 1,
            c if c == separator && depth == 0 => {
                out.push(value[start..i].trim());
                start = i + c.len_utf8();
            }
            _ => {}
        }
    }
    out.push(value[start..].trim());
    out.into_iter().filter(|s| !s.is_empty()).collect()
}

/// A background: a colour or `linear-gradient(180deg, …)`; with a rim drawn as a second
/// background (`fill padding-box, rim border-box`), the fill.
pub fn paint(value: &str) -> Option<Paint> {
    let layers = top_level(value, ',');
    let fill = layers.first()?.trim_end_matches("padding-box").trim();
    // A pearl's `radial-gradient(120% 120% at 32% 22%, …)` (style.rs `pearl_css`) is read by its
    // stops as well, drawn top to bottom: the chrome has no radial fill, and no fill at all was
    // a value nothing could read.
    if let Some(inner) = fill.strip_prefix("linear-gradient(").or_else(|| fill.strip_prefix("radial-gradient(")).and_then(|s| s.strip_suffix(')')) {
        let mut stops = Vec::new();
        for stop in top_level(inner, ',').into_iter().skip(1) {
            let (colour, at) = stop.rsplit_once(' ')?;
            stops.push((color(colour)?, at.trim_end_matches('%').parse::<f32>().ok()? / 100.));
        }
        // A gradient without a stop paints nothing (the drawing reads the first and the last).
        return (!stops.is_empty()).then_some(Paint::Vertical(stops));
    }
    color(fill).map(Paint::Solid)
}

/// The rim of a `fill padding-box, rim border-box` background.
pub fn rim(value: &str) -> Option<Paint> {
    let layers = top_level(value, ',');
    let joined = layers.iter().position(|l| l.ends_with("border-box"))?;
    // The gradient's own commas were split too: put the second layer back together.
    let first_end = layers.iter().position(|l| l.ends_with("padding-box"))?;
    // A style that names the rim before the fill has none we read (and no slice backwards).
    if joined <= first_end {
        return None;
    }
    let rim = layers[first_end + 1..=joined].join(",");
    paint(rim.trim_end_matches("border-box").trim())
}

/// One shadow of a `box-shadow` list.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shadow {
    pub inset: bool,
    pub x: f32,
    pub y: f32,
    pub blur: f32,
    pub spread: f32,
    pub color: Hsla,
}

/// A `box-shadow` value: `none`, or shadows with their lengths and colour in any order.
pub fn shadows(value: &str) -> Vec<Shadow> {
    if value.trim() == "none" {
        return Vec::new();
    }
    top_level(value, ',')
        .into_iter()
        .filter_map(|one| {
            let mut lengths = Vec::new();
            let (mut inset, mut colour) = (false, None);
            for token in top_level(one, ' ') {
                if token == "inset" {
                    inset = true;
                } else if let Some(n) = token.strip_suffix("px").or(Some(token)).and_then(|t| t.parse::<f32>().ok()) {
                    lengths.push(n);
                } else {
                    colour = color(token);
                }
            }
            let at = |i: usize| lengths.get(i).copied().unwrap_or(0.);
            let colour = colour?;
            (colour.a > 0.).then_some(Shadow { inset, x: at(0), y: at(1), blur: at(2), spread: at(3), color: colour })
        })
        .collect()
}

/// A border shorthand: `0`, or a width, a style and a colour.
pub fn border(value: &str) -> Option<(f32, Hsla)> {
    let mut width = 0.;
    let mut colour = None;
    for token in top_level(value, ' ') {
        if let Some(n) = token.strip_suffix("px").and_then(|t| t.parse::<f32>().ok()) {
            width = n;
        } else if token != "solid" && token != "0" {
            colour = color(token);
        }
    }
    let colour = colour?;
    (width > 0. && colour.a > 0.).then_some((width, colour))
}

/// `12px` as 12.
pub fn px(value: &str) -> Option<f32> {
    value.trim().strip_suffix("px").unwrap_or(value.trim()).parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_gradient_is_read_between_its_stops() {
        let fill = paint("linear-gradient(180deg,#222222 0%,#1d1d1d 55%,#1a1a1a 100%) padding-box,linear-gradient(180deg,#3d3d3d 0%,#2d2d2d 40%,#252525 100%) border-box").unwrap();
        let grey = |c: Hsla| (c.to_rgb().r * 255.).round();
        assert_eq!(grey(fill.at(0.)), 34.);
        assert_eq!(grey(fill.at(0.55)), 29.);
        assert_eq!(grey(fill.at(1.)), 26.);
        assert_eq!(grey(fill.at(0.775)), 28.);
        assert_eq!(grey(Paint::Solid(color("#161616").unwrap()).at(0.3)), 22.);
    }

    #[test]
    fn colours_read_as_the_stylesheets_write_them() {
        let c = color("rgba(252, 252, 252, 0.58)").unwrap();
        assert!((c.a - 0.58).abs() < 1e-6);
        assert_eq!(color("#303030"), color("rgb(48 48 48)"));
        assert_eq!(color("#0000004d").unwrap().a, 0x4d as f32 / 255.);
        assert_eq!(shadows("0 0 0 1px #303030, 0 0 0 1px rgba(255, 255, 255, 0.008) inset, 0 10px 28px rgba(0, 0, 0, 0.34)").len(), 3);
        assert!(shadows("0 0 0 1px rgba(255, 255, 255, 0.008) inset")[0].inset);
        assert!(shadows("0 0 transparent").is_empty());
        let fill = paint("linear-gradient(180deg,#222222 0%,#1d1d1d 55%,#1a1a1a 100%) padding-box,linear-gradient(180deg,#3d3d3d 0%,#2d2d2d 40%,#252525 100%) border-box").unwrap();
        assert!(matches!(&fill, Paint::Vertical(stops) if stops.len() == 3 && stops[1].1 == 0.55));
        assert!(matches!(rim("linear-gradient(180deg,#a 0%) padding-box,linear-gradient(180deg,#3d3d3d 0%,#252525 100%) border-box"), Some(Paint::Vertical(s)) if s.len() == 2));
        // Malformed styles give no paint rather than a panic in the frame.
        assert!(paint("linear-gradient(180deg)").is_none());
        assert!(rim("#111 border-box, #222 padding-box").is_none());
    }
}
