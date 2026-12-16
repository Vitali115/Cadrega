//! The shell's visual kit: what the native chrome is drawn with, so it looks as the web
//! build does (docs/shell.md, "The kit").
//!
//! - `fonts` and `text`: Inter as the renderer draws it, the families to ask for, and the
//!   chrome's kinds of text;
//! - `assets`: every icon of the renderer as a file, and `icon(name)` to draw one;
//! - `theme` (with `style` and `css`): the colours and shapes of Settings › Appearance and
//!   the style in use, evaluated as the stylesheets' cascade does; `panel_theme` the panel's
//!   and the Panoramica's; `overlay_ink` the window-wide layers' (⌘K, dialogs, the viewer);
//! - `elements`: surfaces, icon buttons, rows, rules and tips;
//! - `gallery`: all of it on one window (`--kit`).
//!
//! The chrome is built on it stage by stage (docs/shell.md); until then some of what it
//! offers has no caller yet.
#![allow(dead_code)]
pub mod assets;
pub mod composer_ink;
pub mod confirm;
pub mod css;
pub mod edges;
pub mod elements;
pub mod fade;
pub mod faces;
pub mod fonts;
pub mod gallery;
pub mod overlay_ink;
pub mod panel_theme;
pub mod style;
pub mod text;
pub mod theme;

pub use assets::Assets;
#[allow(unused_imports)]
pub use assets::icon;
#[allow(unused_imports)]
pub use css::Mode;
#[allow(unused_imports)]
pub use theme::{Appearance, Theme};

/// What the kit needs from the app before a window opens: its fonts.
pub fn init(cx: &mut gpui::App) {
    fonts::register(cx);
}
