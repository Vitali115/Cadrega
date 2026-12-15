//! The interface font. The web build draws Inter Variable (apps/renderer/src/fonts) with
//! `font-optical-sizing: auto`, or the system font when Settings › Appearance says so. GPUI
//! loads a variable font at its default instance only and has no letter-spacing, so the
//! shell carries Inter as one font per weight and tracking (scripts/shell/fonts.mjs): the
//! weight pinned, the optical-size axis left variable for CoreText to set from the size as
//! Chromium does, the stylesheets' tracking built into the advances.
use gpui::{App, FontFallbacks, SharedString};
use serde::Deserialize;
use std::borrow::Cow;

/// Inter with `letter-spacing: normal`, as the sidebar sets it (sidebar.css `#sidebar`).
pub const INTER: &str = "Inter";
/// Inter with the body's -0.011em (design.css `body`): everything outside the sidebar.
pub const INTER_TRACKED: &str = "Inter Tracked";
/// Inter at optical size 32 with -0.02em, the name in the titlebar (chrome.css `.cc-brand`).
pub const INTER_DISPLAY: &str = "Inter Display";
/// The Mac's own, SF Pro: GPUI's name for it.
pub const SYSTEM: &str = ".SystemUIFont";

/// WOFF2, as the web build's own: CoreText reads it as it is. It must reach GPUI borrowed,
/// which it does from a static: owned bytes go through font-kit, which reads sfnt only.
const FILES: &[&[u8]] = &[
    include_bytes!("../../assets/fonts/Inter-Regular.woff2"),
    include_bytes!("../../assets/fonts/Inter-Medium.woff2"),
    include_bytes!("../../assets/fonts/Inter-SemiBold.woff2"),
    include_bytes!("../../assets/fonts/InterTracked-Regular.woff2"),
    include_bytes!("../../assets/fonts/InterTracked-Medium.woff2"),
    include_bytes!("../../assets/fonts/InterTracked-SemiBold.woff2"),
    include_bytes!("../../assets/fonts/InterDisplay-SemiBold.woff2"),
    // A file's preview tab's title.
    include_bytes!("../../assets/fonts/InterTracked-Italic.woff2"),
];

/// Makes the families above known to GPUI's text system.
pub fn register(cx: &mut App) {
    cx.text_system().add_fonts(FILES.iter().map(|f| Cow::Borrowed(*f)).collect()).expect("the shell's fonts load");
}

/// Settings › Appearance `font`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UiFont {
    #[default]
    Inter,
    System,
}

/// How a piece of text is tracked where the web build draws it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tracking {
    /// `letter-spacing: normal`: the sidebar.
    Normal,
    /// The body's -0.011em: titlebar, tabs, menus, tips.
    Body,
    /// -0.02em at optical size 32: the brand.
    Display,
}

impl UiFont {
    /// The family for text tracked so. The system font tracks itself by size (body
    /// `[data-font="system"]` sets `letter-spacing: normal`).
    pub fn family(self, tracking: Tracking) -> SharedString {
        match (self, tracking) {
            (UiFont::System, _) => SYSTEM.into(),
            (UiFont::Inter, Tracking::Normal) => INTER.into(),
            (UiFont::Inter, Tracking::Body) => INTER_TRACKED.into(),
            (UiFont::Inter, Tracking::Display) => INTER_DISPLAY.into(),
        }
    }

    /// Where glyphs Inter has not come from: the system font, next in the stylesheet's
    /// stack (`"Inter Variable", -apple-system, …`), before the Mac's own cascade. The keys'
    /// ⌘ and ⇧ in a tip are SF's in the app; CoreText's cascade alone takes them elsewhere.
    pub fn fallbacks(self) -> Option<FontFallbacks> {
        match self {
            UiFont::System => None,
            UiFont::Inter => Some(FontFallbacks::from_fonts(vec![".AppleSystemUIFont".to_string()])),
        }
    }
}
