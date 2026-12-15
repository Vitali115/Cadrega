//! The fonts the timeline adds to the kit's (kit/fonts.rs): Inter at 700 and in italic,
//! and Inter's latin-ext file as `Inter Ext`, made by scripts/shell/fonts.mjs from the
//! renderer's own files. The kit's untracked `Inter` 400, 500 and 600 are the rest.
use gpui::App;
use std::borrow::Cow;

const FILES: &[&[u8]] = &[
    include_bytes!("../../assets/fonts/Inter-Bold.woff2"),
    include_bytes!("../../assets/fonts/Inter-Italic.woff2"),
    include_bytes!("../../assets/fonts/Inter-SemiBoldItalic.woff2"),
    include_bytes!("../../assets/fonts/Inter-BoldItalic.woff2"),
    include_bytes!("../../assets/fonts/InterExt-Regular.woff2"),
    include_bytes!("../../assets/fonts/InterExt-SemiBold.woff2"),
    include_bytes!("../../assets/fonts/InterExt-Bold.woff2"),
];

pub fn register(cx: &mut App) {
    cx.text_system().add_fonts(FILES.iter().map(|f| Cow::Borrowed(*f)).collect()).expect("the timeline's fonts load");
}
