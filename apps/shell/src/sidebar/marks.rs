//! The providers' marks, as ModelPicker.tsx draws them (`PROVIDER_PATHS`, the same in
//! Settings, the picker and the sidebar): 24-unit boxes in the current colour (Antigravity's
//! «A» and Muse's handwritten «m» too, monochrome like the others); `__UID__` numbers any ids
//! each copy has. Checked against the TypeScript by the test below.

pub const PATHS: &[(&str, &str)] = &[
    ("codex", r##"<path fill="currentColor" d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"/>"##),
    ("claude", r##"<path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"/>"##),
    ("meta", r##"<path fill="currentColor" d="M5.910168 3.869136C6.77676 3.869136 7.396488 4.545792 7.396488 5.607432C7.39644 6.668832 7.22532 7.62636 6.9414 9.659184C6.737832 11.083512 6.3888 13.258032 6.243168 14.162112C6.522768 13.62756 7.177776 12.378168 7.293936 12.143568C8.665944 9.37464 10.095768 6.901056 10.507824 6.246096C11.054256 5.37168 11.53488 5.021496 12.278328 5.021496C12.66444 5.02152 13.123824 5.216568 13.35156 5.47656C13.660272 5.82948 13.724616 6.398448 13.713864 7.01856C13.697712 7.969752 13.574376 9.486336 13.405272 11.176752C13.329984 11.929368 13.18476 13.465584 13.086912 14.496096C13.965192 12.924768 15.590616 10.034616 16.246104 9.025392C16.817448 8.145648 17.39184 7.579128 18.164064 7.579104C18.83028 7.579104 19.651416 8.049984 19.602528 9.301752C19.530576 11.149344 19.264152 15.173568 19.142568 16.979496C19.959888 15.789912 21.033048 14.029032 21.435552 13.367184C21.842496 12.69792 22.26 12.157008 22.893552 12.138672C23.543688 12.11988 23.97912 12.56184 23.999016 13.244136C24.01872 13.926648 23.61204 14.694144 23.072256 15.56544C22.486488 16.510968 21.830904 17.522952 21.033192 18.467784C20.235552 19.412544 19.502496 20.130768 18.383784 20.130864C17.381832 20.130864 16.676856 19.465032 16.62792 18.246096C16.602432 17.60736 16.723296 16.23372 16.814448 15.160152C16.92 13.917 17.04756 12.716664 17.13672 11.922864C16.256088 13.535496 14.402424 16.912224 13.568352 18.230472C12.752232 19.520136 12.354576 19.974456 11.493168 19.9746C10.631448 19.9746 10.253424 19.353984 10.241208 18.419928C10.227408 17.40684 10.988448 11.323704 11.246088 9.29688C10.828392 10.190784 9.80136 12.385344 9.157224 13.69044C8.534088 14.95332 7.48896 17.135472 6.730464 18.392568C6.184032 19.298256 5.570208 19.974552 4.660152 19.9746C3.750048 19.9746 3.236328 19.362816 3.236328 18.378912C3.236328 17.395056 3.521184 15.755808 3.82716 13.722648C3.980136 12.738744 4.154592 11.667192 4.35156 10.530264C4.495776 9.70752 4.746336 8.260056 4.900392 7.371096C4.20048 8.460936 2.940864 10.422672 2.557608 11.013672C2.1314712 11.670984 1.7489928 12.15024 1.1152344 12.150384C0.415896 12.150384 0.00012789624 11.604528 0 10.970712C0 10.336872 0.3223752 9.848256 0.8457024 8.988288C1.5177672 7.88316 2.725872 6.3768 3.387696 5.585928C4.167744 4.653888 4.947336 3.869256 5.910168 3.869136Z"/>"##),
    ("cursor", r##"<path d="m12 2 10 5v10l-10 5-10-5V7Z" fill="currentColor"/>"##),
    ("demo", r##"<path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="M4 5h16v14H4Zm4 5 3 2.5L8 15m5 0h3"/>"##),
    ("grok", r##"<path fill="currentColor" d="M9.26905 15.284L17.2479 9.36086C17.6391 9.07047 18.1981 9.18374 18.3845 9.63478C19.3655 12.0135 18.9272 14.8721 16.9755 16.8349C15.0238 18.7976 12.3082 19.228 9.8261 18.2477L7.1146 19.5102C11.0037 22.1834 15.7263 21.5223 18.6774 18.5525C21.0182 16.1985 21.7432 12.9897 21.0653 10.0961L21.0714 10.1023C20.0884 5.85143 21.3131 4.15233 23.8218 0.677913C23.8812 0.595532 23.9406 0.513151 24 0.428711L20.6987 3.74866V3.73836L9.267 15.2861"/><path fill="currentColor" d="M7.62249 16.7237C4.83113 14.0422 5.3124 9.89222 7.69417 7.49905C9.45541 5.72786 12.341 5.00497 14.86 6.06768L17.5653 4.81138C17.0779 4.45714 16.4533 4.07613 15.7365 3.80839C12.4966 2.46764 8.6178 3.13492 5.98413 5.78141C3.45081 8.32904 2.65415 12.2463 4.02219 15.5889C5.04412 18.0871 3.36889 19.8541 1.68137 21.6377C1.08337 22.2699 0.483318 22.9022 0 23.5716L7.62045 16.7257"/>"##),
    ("antigravity", r##"<path fill="currentColor" d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"/>"##),
    // T3 Code's OpenCode monolith on the 24 grid (`translate(4 2) scale(.5)` of its 32×40): the
    // frame with its window, and the recessed block in the window's lower half at `.38`, the
    // creatures' inner tone (w9-opencode-creatures §6). Two paths: one with `evenodd` would fill
    // the block solid and lose the second tone.
    ("opencode", OPENCODE),
    // Mistral's pixel «M» on the 24 grid: the official mark's five stripes (7 × 5 cells of 3
    // units, centred), monochrome like the others; the orange of its own preset colours it.
    ("mistral", MISTRAL),
];

/// OpenCode's two-tone mark, as ModelPicker.tsx's `PROVIDER_PATHS.opencode` writes it.
pub const OPENCODE: &str = r##"<path fill="currentColor" fill-opacity=".38" d="M8 10h8v8H8Z"/><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M20 22H4V2h16v20ZM16 6H8v12h8V6Z"/>"##;

/// Mistral's mark, as ModelPicker.tsx's `PROVIDER_PATHS.mistral` writes it.
pub const MISTRAL: &str = r##"<path fill="currentColor" d="M4.5 4.5h3v3h-3Zm12 0h3v3h-3ZM4.5 7.5h6v3h-6Zm9 0h6v3h-6ZM4.5 10.5h15v3h-15ZM4.5 13.5h3v3h-3Zm6 0h3v3h-3Zm6 0h3v3h-3ZM1.5 16.5h9v3h-9Zm12 0h9v3h-9Z"/>"##;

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
        // Mistral's own orange (providers.ts `PRESETS` mistral: mark, light mark).
        "mistral" if light => rgb(0xc94f00).into(),
        "mistral" => rgb(0xff8205).into(),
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
            "mistral" => "mistral",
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
    fn mistral_draws_its_pixel_m_in_its_own_orange() {
        let image = super::pixels(&super::svg("mistral", 0xff8205 << 8 | 0xff), 72).unwrap();
        let frame = image.as_bytes(0).unwrap();
        // 72 px for 24 units: three pixels a unit; (x, y) in units. BGRA.
        let alpha = |x: f32, y: f32| frame[(((y * 3.) as usize) * 72 + (x * 3.) as usize) * 4 + 3];
        assert_eq!((alpha(6., 6.), alpha(18., 6.)), (255, 255), "the two top cells");
        assert_eq!(alpha(12., 6.), 0, "nothing between them");
        assert_eq!(alpha(12., 12.), 255, "the full middle stripe");
        assert_eq!((alpha(9., 15.), alpha(12., 15.), alpha(15., 15.)), (0, 255, 0), "the fourth row's three cells");
        assert_eq!((alpha(2., 18.), alpha(22., 18.), alpha(12., 18.)), (255, 255, 0), "the feet, wider, apart");
        assert_eq!(super::of_started(Some("mistral")), "mistral");
        let ink = gpui::hsla(0., 0., 0.95, 1.);
        // Its preset's mark in each theme (providers.ts `PRESETS` mistral), as model-picker.css draws it.
        assert_eq!(super::tint("mistral", ink, false), gpui::rgb(0xff8205).into());
        assert_eq!(super::tint("mistral", ink, true), gpui::rgb(0xc94f00).into());
        assert_eq!((super::preset_tint("mistral", false), super::preset_tint("mistral", true)), (Some(gpui::rgb(0xff8205).into()), Some(gpui::rgb(0xc94f00).into())));
        let css = include_str!("../../../renderer/src/model-picker.css");
        assert!(css.contains(":where(.model-picker,.orchestra-mark) .provider-mark.mistral { color:#ff8205 }"));
        assert!(css.contains("body.synara-light :where(.model-picker,.orchestra-mark) .provider-mark.mistral { color:#c94f00 }"));
        let mut colors = std::collections::BTreeMap::new();
        assert_eq!(super::account_preset("mistral", None, &colors), Some("mistral"));
        colors.insert("mistral:work".to_string(), "aqua".to_string());
        assert_eq!(super::account_preset("mistral", Some("mistral:work"), &colors), Some("aqua"));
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
        // Muse's mark uses currentColor like the others; given its blue tint (#459cff),
        // GPUI's BGRA pixels put blue (0xff) first, not red.
        let paths = super::paths_of("meta");
        assert!(paths.contains("currentColor") && !paths.contains("Gradient"));
        let image = super::pixels(&super::svg("meta", 0x459cff << 8 | 0xff), 72).unwrap();
        let frame = image.as_bytes(0).unwrap();
        let painted: Vec<&[u8]> = frame.chunks_exact(4).filter(|px| px[3] == 255).collect();
        assert!(!painted.is_empty());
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
        let table = [("terracotta", [0xc6, 0x78, 0x5c], [0xb0, 0x60, 0x3f]), ("coral", [0xef, 0x72, 0x62], [0xc4, 0x45, 0x2f]), ("blue", [0x45, 0x9c, 0xff], [0x1f, 0x6f, 0xe0]), ("violet", [0x83, 0x8a, 0xff], [0x5d, 0x56, 0xd8]), ("aqua", [0x3f, 0xbf, 0xce], [0x13, 0x80, 0x8f]), ("pink", [0xe6, 0x7d, 0xaa], [0xbb, 0x40, 0x79]), ("green", [0x5c, 0xc3, 0x8d], [0x26, 0x82, 0x50]), ("graphite", [0xf5, 0xf5, 0xf5], [0x0a, 0x0a, 0x0a]), ("mistral", [0xff, 0x82, 0x05], [0xc9, 0x4f, 0x00])];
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
