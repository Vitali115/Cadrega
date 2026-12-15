//! The providers' marks, as ModelPicker.tsx draws them (`PROVIDER_PATHS`, the same in
//! Settings, the picker and the sidebar): 24-unit boxes in the current colour (Antigravity's
//! «A» too, monochrome like the others), Meta's gradients its own; `__UID__` numbers the ids
//! each copy has. Checked against the TypeScript by the test below.

pub const PATHS: &[(&str, &str)] = &[
    ("codex", r##"<path fill="currentColor" d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"/>"##),
    ("claude", r##"<path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"/>"##),
    ("meta", r##"<path d="M6.897 4h-.024l-.031 2.615h.022c1.715 0 3.046 1.357 5.94 6.246l.175.297.012.02 1.62-2.438-.012-.019a48.763 48.763 0 00-1.098-1.716 28.01 28.01 0 00-1.175-1.629C10.413 4.932 8.812 4 6.896 4z" fill="url(#lobe-icons-meta-0-__UID__)"/><path d="M6.873 4C4.95 4.01 3.247 5.258 2.02 7.17a4.352 4.352 0 00-.01.017l2.254 1.231.011-.017c.718-1.083 1.61-1.774 2.568-1.785h.021L6.896 4h-.023z" fill="url(#lobe-icons-meta-1-__UID__)"/><path d="M2.019 7.17l-.011.017C1.2 8.447.598 9.995.274 11.664l-.005.022 2.534.6.004-.022c.27-1.467.786-2.828 1.456-3.845l.011-.017L2.02 7.17z" fill="url(#lobe-icons-meta-2-__UID__)"/><path d="M2.807 12.264l-2.533-.6-.005.022c-.177.918-.267 1.851-.269 2.786v.023l2.598.233v-.023a12.591 12.591 0 01.21-2.44z" fill="url(#lobe-icons-meta-3-__UID__)"/><path d="M2.677 15.537a5.462 5.462 0 01-.079-.813v-.022L0 14.468v.024a8.89 8.89 0 00.146 1.652l2.535-.585a4.106 4.106 0 01-.004-.022z" fill="url(#lobe-icons-meta-4-__UID__)"/><path d="M3.27 16.89c-.284-.31-.484-.756-.589-1.328l-.004-.021-2.535.585.004.021c.192 1.01.568 1.85 1.106 2.487l.014.017 2.018-1.745a2.106 2.106 0 01-.015-.016z" fill="url(#lobe-icons-meta-5-__UID__)"/><path d="M10.78 9.654c-1.528 2.35-2.454 3.825-2.454 3.825-2.035 3.2-2.739 3.917-3.871 3.917a1.545 1.545 0 01-1.186-.508l-2.017 1.744.014.017C2.01 19.518 3.058 20 4.356 20c1.963 0 3.374-.928 5.884-5.33l1.766-3.13a41.283 41.283 0 00-1.227-1.886z" fill="#0082FB"/><path d="M13.502 5.946l-.016.016c-.4.43-.786.908-1.16 1.416.378.483.768 1.024 1.175 1.63.48-.743.928-1.345 1.367-1.807l.016-.016-1.382-1.24z" fill="url(#lobe-icons-meta-6-__UID__)"/><path d="M20.918 5.713C19.853 4.633 18.583 4 17.225 4c-1.432 0-2.637.787-3.723 1.944l-.016.016 1.382 1.24.016-.017c.715-.747 1.408-1.12 2.176-1.12.826 0 1.6.39 2.27 1.075l.015.016 1.589-1.425-.016-.016z" fill="#0082FB"/><path d="M23.998 14.125c-.06-3.467-1.27-6.566-3.064-8.396l-.016-.016-1.588 1.424.015.016c1.35 1.392 2.277 3.98 2.361 6.971v.023h2.292v-.022z" fill="url(#lobe-icons-meta-7-__UID__)"/><path d="M23.998 14.15v-.023h-2.292v.022c.004.14.006.282.006.424 0 .815-.121 1.474-.368 1.95l-.011.022 1.708 1.782.013-.02c.62-.96.946-2.293.946-3.91 0-.083 0-.165-.002-.247z" fill="url(#lobe-icons-meta-8-__UID__)"/><path d="M21.344 16.52l-.011.02c-.214.402-.519.67-.917.787l.778 2.462a3.493 3.493 0 00.438-.182 3.558 3.558 0 001.366-1.218l.044-.065.012-.02-1.71-1.784z" fill="url(#lobe-icons-meta-9-__UID__)"/><path d="M19.92 17.393c-.262 0-.492-.039-.718-.14l-.798 2.522c.449.153.927.222 1.46.222.492 0 .943-.073 1.352-.215l-.78-2.462c-.167.05-.341.075-.517.073z" fill="url(#lobe-icons-meta-10-__UID__)"/><path d="M18.323 16.534l-.014-.017-1.836 1.914.016.017c.637.682 1.246 1.105 1.937 1.337l.797-2.52c-.291-.125-.573-.353-.9-.731z" fill="url(#lobe-icons-meta-11-__UID__)"/><path d="M18.309 16.515c-.55-.642-1.232-1.712-2.303-3.44l-1.396-2.336-.011-.02-1.62 2.438.012.02.989 1.668c.959 1.61 1.74 2.774 2.493 3.585l.016.016 1.834-1.914a2.353 2.353 0 01-.014-.017z" fill="url(#lobe-icons-meta-12-__UID__)"/><defs><linearGradient id="lobe-icons-meta-0-__UID__" x1="75.897%" x2="26.312%" y1="89.199%" y2="12.194%"><stop offset=".06%" stop-color="#0867DF"/><stop offset="45.39%" stop-color="#0668E1"/><stop offset="85.91%" stop-color="#0064E0"/></linearGradient><linearGradient id="lobe-icons-meta-1-__UID__" x1="21.67%" x2="97.068%" y1="75.874%" y2="23.985%"><stop offset="13.23%" stop-color="#0064DF"/><stop offset="99.88%" stop-color="#0064E0"/></linearGradient><linearGradient id="lobe-icons-meta-2-__UID__" x1="38.263%" x2="60.895%" y1="89.127%" y2="16.131%"><stop offset="1.47%" stop-color="#0072EC"/><stop offset="68.81%" stop-color="#0064DF"/></linearGradient><linearGradient id="lobe-icons-meta-3-__UID__" x1="47.032%" x2="52.15%" y1="90.19%" y2="15.745%"><stop offset="7.31%" stop-color="#007CF6"/><stop offset="99.43%" stop-color="#0072EC"/></linearGradient><linearGradient id="lobe-icons-meta-4-__UID__" x1="52.155%" x2="47.591%" y1="58.301%" y2="37.004%"><stop offset="7.31%" stop-color="#007FF9"/><stop offset="100%" stop-color="#007CF6"/></linearGradient><linearGradient id="lobe-icons-meta-5-__UID__" x1="37.689%" x2="61.961%" y1="12.502%" y2="63.624%"><stop offset="7.31%" stop-color="#007FF9"/><stop offset="100%" stop-color="#0082FB"/></linearGradient><linearGradient id="lobe-icons-meta-6-__UID__" x1="34.808%" x2="62.313%" y1="68.859%" y2="23.174%"><stop offset="27.99%" stop-color="#007FF8"/><stop offset="91.41%" stop-color="#0082FB"/></linearGradient><linearGradient id="lobe-icons-meta-7-__UID__" x1="43.762%" x2="57.602%" y1="6.235%" y2="98.514%"><stop offset="0%" stop-color="#0082FB"/><stop offset="99.95%" stop-color="#0081FA"/></linearGradient><linearGradient id="lobe-icons-meta-8-__UID__" x1="60.055%" x2="39.88%" y1="4.661%" y2="69.077%"><stop offset="6.19%" stop-color="#0081FA"/><stop offset="100%" stop-color="#0080F9"/></linearGradient><linearGradient id="lobe-icons-meta-9-__UID__" x1="30.282%" x2="61.081%" y1="59.32%" y2="33.244%"><stop offset="0%" stop-color="#027AF3"/><stop offset="100%" stop-color="#0080F9"/></linearGradient><linearGradient id="lobe-icons-meta-10-__UID__" x1="20.433%" x2="82.112%" y1="50.001%" y2="50.001%"><stop offset="0%" stop-color="#0377EF"/><stop offset="99.94%" stop-color="#0279F1"/></linearGradient><linearGradient id="lobe-icons-meta-11-__UID__" x1="40.303%" x2="72.394%" y1="35.298%" y2="57.811%"><stop offset=".19%" stop-color="#0471E9"/><stop offset="100%" stop-color="#0377EF"/></linearGradient><linearGradient id="lobe-icons-meta-12-__UID__" x1="32.254%" x2="68.003%" y1="19.719%" y2="84.908%"><stop offset="27.65%" stop-color="#0867DF"/><stop offset="100%" stop-color="#0471E9"/></linearGradient></defs>"##),
    ("cursor", r##"<path d="m12 2 10 5v10l-10 5-10-5V7Z" fill="currentColor"/>"##),
    ("demo", r##"<path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="M4 5h16v14H4Zm4 5 3 2.5L8 15m5 0h3"/>"##),
    ("grok", r##"<path fill="currentColor" d="M9.26905 15.284L17.2479 9.36086C17.6391 9.07047 18.1981 9.18374 18.3845 9.63478C19.3655 12.0135 18.9272 14.8721 16.9755 16.8349C15.0238 18.7976 12.3082 19.228 9.8261 18.2477L7.1146 19.5102C11.0037 22.1834 15.7263 21.5223 18.6774 18.5525C21.0182 16.1985 21.7432 12.9897 21.0653 10.0961L21.0714 10.1023C20.0884 5.85143 21.3131 4.15233 23.8218 0.677913C23.8812 0.595532 23.9406 0.513151 24 0.428711L20.6987 3.74866V3.73836L9.267 15.2861"/><path fill="currentColor" d="M7.62249 16.7237C4.83113 14.0422 5.3124 9.89222 7.69417 7.49905C9.45541 5.72786 12.341 5.00497 14.86 6.06768L17.5653 4.81138C17.0779 4.45714 16.4533 4.07613 15.7365 3.80839C12.4966 2.46764 8.6178 3.13492 5.98413 5.78141C3.45081 8.32904 2.65415 12.2463 4.02219 15.5889C5.04412 18.0871 3.36889 19.8541 1.68137 21.6377C1.08337 22.2699 0.483318 22.9022 0 23.5716L7.62045 16.7257"/>"##),
    ("antigravity", r##"<path fill="currentColor" d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"/>"##),
    // T3 Code's OpenCode monolith on the 24 grid (`translate(4 2) scale(.5)` of its 32×40): the
    // frame with its window, and the recessed block in the window's lower half at `.38`, the
    // creatures' inner tone (w9-opencode-creatures §6). Two paths: one with `evenodd` would fill
    // the block solid and lose the second tone.
    ("opencode", OPENCODE),
];

/// OpenCode's two-tone mark, as ModelPicker.tsx's `PROVIDER_PATHS.opencode` writes it.
pub const OPENCODE: &str = r##"<path fill="currentColor" fill-opacity=".38" d="M8 10h8v8H8Z"/><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M20 22H4V2h16v20ZM16 6H8v12h8V6Z"/>"##;

/// The Orchestra mark at rest (orchestra_mark.rs's squircle, stroked as it is at 16 points),
/// still: what a started chat shows where its provider's mark would be when its provider is
/// missing or one this build does not know. Never the diagnostic `demo` mark, which is the
/// provider demo's alone: a fork's chats once showed it, and the person took them for the
/// diagnostic provider.
const ORCHESTRA: &str = r#"<path fill="none" stroke="currentColor" stroke-width="2" d="M12 3C19.2 3 21 4.8 21 12S19.2 21 12 21 3 19.2 3 12 4.8 3 12 3Z"/>"#;

/// What a mark's name draws: a provider's own paths, Orchestra's, or ProviderMark's box.
fn paths_of(provider: &str) -> &'static str {
    match PATHS.iter().find(|(p, _)| *p == provider) {
        Some((_, paths)) => paths,
        None if provider == "orchestra" => ORCHESTRA,
        None => r#"<path d="M4 2h16v19H4Z" fill="currentColor"/>"#,
    }
}

/// The mark a started chat shows for its provider: the provider's own when this build has it,
/// else Orchestra's (a provider missing, unknown, or written otherwise).
pub fn of_started(provider: Option<&str>) -> &'static str {
    let provider = provider.map(str::trim).unwrap_or_default();
    PATHS.iter().find(|(p, _)| *p == provider).map_or("orchestra", |(p, _)| p)
}

use gpui::{AnyElement, Hsla, ImageSource, IntoElement, RenderImage, Rgba, Styled, img, px, rgb};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

/// The colour a provider's mark has in the pages (model-picker.css, `.provider-mark.<id>`,
/// the same in the activity panel and Subagenti): design D draws a started chat's mark in it
/// everywhere, so who works reads from the colour. Meta's paints its own; Grok's and OpenCode's
/// are the text's ink (their marks are monochrome by brand); Antigravity's and one this build
/// does not know, ProviderMark's grey.
pub fn tint(provider: &str, ink: Hsla, light: bool) -> Hsla {
    match provider {
        "claude" => rgb(0xc6785c).into(),
        "codex" => rgb(0x838aff).into(),
        "meta" => rgb(0x459cff).into(),
        "grok" | "orchestra" | "opencode" => ink,
        "demo" if light => rgb(0x414947).into(),
        "demo" => rgb(0xb6bebc).into(),
        _ => rgb(0x969696).into(),
    }
}

/// The colour preset an account wears (providers.ts `cardPreset`): the one the person chose for
/// it (`appearance.providers.colors` by its instance id, then its provider's default account's),
/// else its provider's own (`NATIVE_PRESETS`). An instance of another provider is not this one's.
/// None for a provider with neither: its mark keeps `tint`. OpenCode has no native colour (its
/// mark is the text's ink, w9-opencode-creatures §5): an OpenCode account wears the colour chosen
/// for it, else none. The presets are providers.ts
/// `PRESETS`, as the work log's shades read them (`timeline::worklog::tint::PRESETS`).
pub fn account_preset(provider: &str, instance: Option<&str>, colors: &std::collections::BTreeMap<String, String>) -> Option<&'static str> {
    use crate::timeline::worklog::tint::PRESETS;
    let preset = |id: Option<&String>| id.and_then(|id| PRESETS.iter().find(|p| p.id == id.as_str())).map(|p| p.id);
    let own = instance.filter(|i| i.split(':').next() == Some(provider)).and_then(|i| preset(colors.get(i)));
    own.or_else(|| preset(colors.get(&format!("{provider}:default")))).or_else(|| {
        let native = match provider {
            "codex" => "violet",
            "claude" => "terracotta",
            "antigravity" => "amber",
            "grok" => "graphite",
            "meta" => "blue",
            "demo" => "sage",
            // "opencode" and the providers this build does not know.
            _ => return None,
        };
        PRESETS.iter().find(|p| p.id == native).map(|p| p.id)
    })
}

/// A preset's mark colour, in the dark theme or the light one (providers.ts `PRESETS` `mark`,
/// `light.mark`).
pub fn preset_tint(preset: &str, light: bool) -> Option<Hsla> {
    let p = crate::timeline::worklog::tint::PRESETS.iter().find(|p| p.id == preset)?;
    let hex = if light { p.light_mark } else { p.mark };
    u32::from_str_radix(hex.trim_start_matches('#'), 16).ok().map(|n| rgb(n).into())
}

/// A provider's mark at `size`, as ProviderMark draws it: its paths in `color` (the text's
/// colour round it, which `currentColor` is in the web build, or the provider's own: `tint`),
/// Meta's own colours its own. A provider with no mark gets
/// ProviderMark's fallback box.
pub fn mark(provider: &str, color: Hsla, size: f32) -> AnyElement {
    match image(provider, color) {
        Some(image) => img(ImageSource::Render(image)).flex_none().size(px(size)).into_any_element(),
        None => gpui::div().flex_none().size(px(size)).into_any_element(),
    }
}

/// The mark as pixels, three times its box so it stays sharp on a Retina screen. Rasterized
/// here rather than handed to GPUI as an SVG image: GPUI's own SVG path gives its texture the
/// RGBA pixels it gets from resvg where the texture wants BGRA (its PNG and JPEG paths swap
/// them), so a mark in one grey looked right and Meta's blue came out orange in the menus.
fn image(provider: &str, color: Hsla) -> Option<Arc<RenderImage>> {
    thread_local! {
        static DRAWN: RefCell<HashMap<(String, u32), Arc<RenderImage>>> = RefCell::new(HashMap::new());
    }
    let rgba = Rgba::from(color);
    let byte = |c: f32| (c.clamp(0., 1.) * 255.).round() as u32;
    let key = (byte(rgba.r) << 24) | (byte(rgba.g) << 16) | (byte(rgba.b) << 8) | byte(rgba.a);
    DRAWN.with(|drawn| {
        if let Some(image) = drawn.borrow().get(&(provider.to_string(), key)) {
            return Some(image.clone());
        }
        let svg = svg(provider, key);
        let image = pixels(&svg, 72)?;
        drawn.borrow_mut().insert((provider.to_string(), key), image.clone());
        Some(image)
    })
}

/// The mark's SVG in one colour, `key` its RGBA packed.
fn svg(provider: &str, key: u32) -> String {
    let ink = format!("#{:06x}", key >> 8);
    let alpha = (key & 0xff) as f32 / 255.;
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="72" height="72"><g opacity="{alpha}">{}</g></svg>"#,
        paths_of(provider).replace("__UID__", "m").replace("currentColor", &ink),
    )
}

/// An SVG drawn into a square of `side` pixels: tiny-skia's premultiplied RGBA made the
/// straight BGRA GPUI's images are.
fn pixels(svg: &str, side: u32) -> Option<Arc<RenderImage>> {
    let tree = resvg::usvg::Tree::from_str(svg, &resvg::usvg::Options::default()).ok()?;
    let mut pixmap = resvg::tiny_skia::Pixmap::new(side, side)?;
    let k = side as f32 / tree.size().width();
    resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(k, k), &mut pixmap.as_mut());
    let mut data = pixmap.take();
    for px in data.chunks_exact_mut(4) {
        let a = px[3] as f32 / 255.;
        if a > 0. {
            for c in &mut px[..3] {
                *c = ((*c as f32 / a).round()).min(255.) as u8;
            }
        }
        px.swap(0, 2);
    }
    let buffer = image::ImageBuffer::from_raw(side, side, data)?;
    Some(Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(buffer)])))
}

/// A provider's mark as an SVG whose one colour is `{color}` (the work log's `Paint::Svg`):
/// the timeline's rows draw it where an agent's creature would be (docs/orchestra.md). Made
/// once per provider and kept for the process: there are a handful.
pub fn markup(provider: &str) -> &'static str {
    thread_local! {
        static MADE: RefCell<HashMap<String, &'static str>> = RefCell::new(HashMap::new());
    }
    MADE.with(|made| {
        *made.borrow_mut().entry(provider.to_string()).or_insert_with(|| {
            let paths = paths_of(provider);
            let svg = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">{}</svg>"#, paths.replace("__UID__", "w").replace("currentColor", "{color}"));
            Box::leak(svg.into_boxed_str())
        })
    })
}

#[cfg(test)]
mod tests {
    use super::PATHS;

    #[test]
    fn every_markup_draws_in_its_colour() {
        for (provider, _) in PATHS {
            let svg = super::markup(provider).replace("{color}", "rgba(10,20,30,1)");
            assert!(resvg::usvg::Tree::from_str(&svg, &resvg::usvg::Options::default()).is_ok(), "{provider}'s markup does not parse");
        }
        assert!(std::ptr::eq(super::markup("claude"), super::markup("claude")));
        assert!(super::markup("newcomer").contains("{color}"));
    }

    #[test]
    fn a_started_chat_without_a_known_provider_shows_orchestra_never_the_diagnostic_mark() {
        assert_eq!([Some("codex"), Some("demo"), None, Some(""), Some("unknown"), Some("newcomer")].map(super::of_started), ["codex", "demo", "orchestra", "orchestra", "orchestra", "orchestra"]);
        let svg = super::markup("orchestra").replace("{color}", "rgba(10,20,30,1)");
        assert!(resvg::usvg::Tree::from_str(&svg, &resvg::usvg::Options::default()).is_ok());
        assert!(super::markup("orchestra").contains("stroke=\"{color}\"") && !super::markup("orchestra").contains("M4 5h16v14H4Z"));
    }

    #[test]
    fn the_marks_are_the_web_builds() {
        let web = include_str!("../../../renderer/src/ModelPicker.tsx");
        for (provider, paths) in PATHS {
            assert!(web.contains(paths), "{provider}'s mark differs from ModelPicker.tsx's");
        }
    }

    #[test]
    fn opencode_draws_its_frame_whole_its_window_empty_and_its_block_at_the_inner_tone() {
        // Through resvg, as the sidebar, the picker and the work log draw it: #336699 at full
        // alpha on the frame, the same colour at .38 on the block, nothing in the window's top.
        let image = super::pixels(&super::svg("opencode", 0x336699 << 8 | 0xff), 72).unwrap();
        let frame = image.as_bytes(0).unwrap();
        // 72 px for 24 units: three pixels a unit; (x, y) in units.
        let at = |x: f32, y: f32| {
            let (px, py) = ((x * 3.) as usize, (y * 3.) as usize);
            let i = (py * 72 + px) * 4;
            [frame[i], frame[i + 1], frame[i + 2], frame[i + 3]]
        };
        // BGRA: #336699 is 0x99, 0x66, 0x33.
        assert_eq!(at(5., 12.), [0x99, 0x66, 0x33, 0xff], "the frame's wall");
        assert_eq!(at(12., 3.), [0x99, 0x66, 0x33, 0xff], "the frame's top");
        assert_eq!(at(12., 8.)[3], 0, "the window above the block is a hole");
        let block = at(12., 14.);
        // Straight again from tiny-skia's premultiplied pixels: within a unit of the frame's colour.
        assert!(block[..3].iter().zip([0x99u8, 0x66, 0x33]).all(|(c, w)| (*c as i32 - w as i32).abs() <= 1), "the block is the frame's colour: {block:?}");
        assert!((block[3] as i32 - 97).abs() <= 1, "the block at .38: alpha {}", block[3]);
        assert_eq!(at(2., 12.)[3], 0, "outside the 16-unit monolith");
        // Monochrome like Grok's: the text's ink in the pages, no colour of its own.
        let ink = gpui::hsla(0., 0., 0.95, 1.);
        assert_eq!(super::tint("opencode", ink, false), ink);
        assert_eq!(super::tint("opencode", ink, true), ink);
        assert_eq!(super::of_started(Some("opencode")), "opencode");
        // The work log's markup keeps both tones.
        let markup = super::markup("opencode");
        assert!(markup.contains(r#"fill="{color}" fill-opacity=".38""#) && markup.contains(r#"fill-rule="evenodd""#));
    }

    #[test]
    fn an_opencode_account_wears_only_the_colour_chosen_for_it() {
        let mut colors: std::collections::BTreeMap<String, String> = [("opencode:zen".to_string(), "aqua".to_string())].into();
        assert_eq!(super::account_preset("opencode", Some("opencode:zen"), &colors), Some("aqua"));
        assert_eq!(super::account_preset("opencode", None, &colors), None, "no native colour: its mark keeps the ink");
        colors.insert("opencode:default".into(), "coral".into());
        assert_eq!(super::account_preset("opencode", None, &colors), Some("coral"));
        assert_eq!(super::account_preset("opencode", Some("opencode:other"), &colors), Some("coral"), "the default account's colour");
    }

    #[test]
    fn every_mark_draws() {
        for (provider, _) in PATHS {
            assert!(super::image(provider, gpui::hsla(0., 0., 0.6, 1.)).is_some(), "{provider}'s mark does not draw");
        }
    }

    #[test]
    fn antigravity_draws_in_the_colour_it_is_given_like_the_others() {
        // Its «A» alone, monochrome in the sidebar and the composer: no colours of its own.
        let paths = super::paths_of("antigravity");
        assert!(paths.contains("currentColor") && !paths.contains("Gradient") && !paths.contains("filter") && !paths.contains('#'));
        let image = super::pixels(&super::svg("antigravity", 0x336699 << 8 | 0xff), 72).unwrap();
        let frame = image.as_bytes(0).unwrap();
        let painted: Vec<&[u8]> = frame.chunks_exact(4).filter(|px| px[3] == 255).collect();
        assert!(!painted.is_empty());
        // BGRA: #336699 is 0x99, 0x66, 0x33.
        assert!(painted.iter().all(|px| px[..3] == [0x99, 0x66, 0x33]), "antigravity's mark paints a colour of its own");
    }

    #[test]
    fn antigravity_keeps_its_brand_colours_for_the_web_pickers_only() {
        // The web build's open model picker and provider choosers draw its brand mark
        // (PROVIDER_BRAND_PATHS, `<ProviderMark brand />`); the shell has only neutral places
        // (sidebar, Orchestra rows, the side pictures), so its mark stays the «A» in one colour.
        let web = include_str!("../../../renderer/src/ModelPicker.tsx");
        let brand = web.split("PROVIDER_BRAND_PATHS").nth(1).expect("the web build has brand marks");
        assert!(["#FFE432", "#FC413D", "#00B95C", "#3186FF"].iter().all(|c| brand.contains(c)));
        let paths = super::paths_of("antigravity");
        assert!(!paths.contains("<mask") && !paths.contains("#3186FF"));
    }

    #[test]
    fn meta_draws_blue_as_gpui_wants_its_pixels() {
        // GPUI's images are BGRA: Meta's #0082FB is blue 0xFB first, not red.
        let image = super::pixels(&super::svg("meta", 0x99999 << 8 | 0xff), 72).unwrap();
        let frame = image.as_bytes(0).unwrap();
        let painted: Vec<&[u8]> = frame.chunks_exact(4).filter(|px| px[3] == 255).collect();
        let (blue, red) = painted.iter().fold((0u64, 0u64), |(b, r), px| (b + px[0] as u64, r + px[2] as u64));
        assert!(blue > red * 2, "meta's mark is not blue: blue {blue}, red {red}");
        // The pages' colours, one per provider.
        let ink = gpui::hsla(0., 0., 0.95, 1.);
        let hex = |c: gpui::Hsla| {
            let c = gpui::Rgba::from(c);
            [c.r, c.g, c.b].map(|v| (v * 255.).round() as u8)
        };
        assert_eq!(hex(super::tint("claude", ink, false)), [0xc6, 0x78, 0x5c]);
        assert_eq!(super::tint("grok", ink, true), ink);
        assert_eq!(hex(super::tint("demo", ink, true)), [0x41, 0x49, 0x47]);
    }

    #[test]
    fn an_account_wears_the_colour_chosen_for_it_else_its_providers_own() {
        let colors: std::collections::BTreeMap<String, String> =
            [("claude:work".to_string(), "coral".to_string()), ("codex:default".to_string(), "aqua".to_string()), ("claude:odd".to_string(), "no-such".to_string())].into();
        // Its own, then its provider's default account's, then its provider's native colour.
        assert_eq!(super::account_preset("claude", Some("claude:work"), &colors), Some("coral"));
        assert_eq!(super::account_preset("codex", Some("codex:other"), &colors), Some("aqua"));
        assert_eq!(super::account_preset("claude", None, &colors), Some("terracotta"));
        assert_eq!(super::account_preset("claude", Some("claude:odd"), &colors), Some("terracotta"), "a name no preset has is none");
        assert_eq!(super::account_preset("codex", Some("claude:work"), &colors), Some("aqua"), "another provider's account is not this one's");
        assert_eq!(super::account_preset("orchestra", None, &colors), None);
        let hex = |c: gpui::Hsla| {
            let c = gpui::Rgba::from(c);
            [c.r, c.g, c.b].map(|v| (v * 255.).round() as u8)
        };
        // providers.ts: dark and light marks.
        let table = [("terracotta", [0xc6, 0x78, 0x5c], [0xb0, 0x60, 0x3f]), ("coral", [0xef, 0x72, 0x62], [0xc4, 0x45, 0x2f]), ("blue", [0x45, 0x9c, 0xff], [0x1f, 0x6f, 0xe0]), ("violet", [0x83, 0x8a, 0xff], [0x5d, 0x56, 0xd8]), ("aqua", [0x3f, 0xbf, 0xce], [0x13, 0x80, 0x8f]), ("pink", [0xe6, 0x7d, 0xaa], [0xbb, 0x40, 0x79]), ("green", [0x5c, 0xc3, 0x8d], [0x26, 0x82, 0x50]), ("graphite", [0xf5, 0xf5, 0xf5], [0x0a, 0x0a, 0x0a])];
        for (preset, dark, light) in table {
            assert_eq!((hex(super::preset_tint(preset, false).unwrap()), hex(super::preset_tint(preset, true).unwrap())), (dark, light), "{preset}");
        }
        assert!(super::preset_tint("nope", false).is_none());
        let web = include_str!("../../../renderer/src/providers.ts");
        for (preset, dark, _) in table {
            assert!(web.contains(&format!("id: \"{preset}\"")) && web.contains(&format!("mark: \"#{:02x}{:02x}{:02x}\"", dark[0], dark[1], dark[2])), "{preset} differs from providers.ts");
        }
    }
}
