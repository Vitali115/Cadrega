//! The composer's colours and surfaces (design.css `.chat-composer`, runtime.css, the joined
//! run of styles/shapes.css, permissions.css, stash.css, floating-chat.css, steering-queue.css,
//! model-picker.css, usage.css). Each is a declaration as its stylesheet writes it, evaluated
//! by the theme's cascade (theme.rs): the style's custom properties first, then the literal,
//! in the light theme the generated sheet's mirror (`Mirror`), a light literal behind the same
//! properties (`Chain`), or a light rule of its own (`Is`).
//!
//! In the light theme the style's `--s-composer-*` win over design.css's hand-written
//! `body.synara-light .chat-composer` (the generated sheet comes later at the same
//! specificity): Flat's card is #f0f0f0 edged #dddddd; only its `color: #333` survives.
use super::css::Paint;
use super::theme::{Cascade, Light::*, Surface, SurfaceDecl, decl};
use gpui::Hsla;

#[derive(Clone, Debug, PartialEq)]
pub struct ComposerInk {
    /// The style joins the run's controls into one pill (`--s-run: joined`): Fumé.
    pub joined: bool,
    /// The card (`.chat-composer`); its radius is the style's when it sets one, else 23 on its
    /// own row and 28 on one line.
    pub card: Surface,
    pub card_radius: Option<f32>,
    pub card_focus: Hsla,
    /// The field: text, placeholder, caret, selection.
    pub text: Hsla,
    pub placeholder: Hsla,
    pub caret: Hsla,
    pub selection: Hsla,
    /// The model button: its grey at rest, the text's under the pointer, the chevron.
    pub model_ink: Hsla,
    pub model_ink_hover: Hsla,
    pub chevron: Hsla,
    /// The model's own ground at rest (transparent in Flat) and under the pointer or open.
    pub model_ground: Surface,
    pub model_hover: Paint,
    /// The run's other members (the permission, the stash, the joined ring) at rest and lit.
    pub run: Surface,
    pub run_hover: Paint,
    pub run_ink: Hsla,
    pub run_ink_hover: Hsla,
    pub run_chevron: Hsla,
    /// The groove between two segments of the joined pill, and the hair of light after it.
    pub divider: Hsla,
    pub divider_light: Hsla,
    /// «Accesso completo» in orange, and the dot of a mode kept for the next turn.
    pub full_access: Hsla,
    pub pending: Hsla,
    /// The «+» (`.attachment-button`).
    pub button: Surface,
    pub button_hover: Paint,
    pub button_ink: Hsla,
    /// Send (`.submit-button`): the primary button and its glyph.
    pub primary: Surface,
    pub primary_hover: Paint,
    pub primary_ink: Hsla,
    /// The secondary microphone: glyph at rest and lit, and its ground when lit.
    pub mic: Hsla,
    pub mic_hover: Hsla,
    pub mic_ground: Hsla,
    /// The context ring: its glyph's grey, its ground when lit (on one line), its track and arcs.
    pub ring_ink: Hsla,
    pub ring_ground: Hsla,
    pub ring_ink_hover: Hsla,
    pub ring_track: Hsla,
    pub ring_fill: Hsla,
    pub ring_high: Hsla,
    pub ring_full: Hsla,
    /// The new chat's tray (`.fc-tray`) and its chips (`.cb-chip`).
    pub tray: Surface,
    pub tray_ink: Hsla,
    pub tray_hover: Hsla,
    /// The attachments' strip: an image's frame, a file's card, its second line and icon, the
    /// remove button; an attached chat's blue.
    pub preview_edge: Hsla,
    pub preview_ground: Hsla,
    pub file: Surface,
    pub file_meta: Hsla,
    pub file_icon: Hsla,
    pub remove_ground: Hsla,
    pub remove_edge: Hsla,
    pub mention: Hsla,
    /// The bands' card (`.steering-queue`, `.composer-attempt`), a queued row and its chips.
    pub band: Surface,
    pub band_ink: Hsla,
    pub queue_row: Hsla,
    pub queue_text: Hsla,
    pub queue_chip: Hsla,
    pub queue_chip_hover: Hsla,
    pub queue_icon_hover: Hsla,
    pub queue_error: Hsla,
    /// The error banner (`.error-banner`).
    pub notice_ground: Hsla,
    pub notice_ink: Hsla,
    /// The approval's card (`.permission-card`).
    pub approval_ground: Hsla,
    /// The popovers: the model picker's surface and inks, the menus' rows.
    pub picker: Surface,
    pub picker_text: Hsla,
    pub picker_row: Hsla,
    pub picker_row_hover: Hsla,
    pub picker_caption: Hsla,
    pub picker_track: Hsla,
    pub picker_muted: Hsla,
    pub menu_heading: Hsla,
    pub menu_text: Hsla,
    pub menu_row_hover: Hsla,
    pub usage_ok: Hsla,
    pub usage_low: Hsla,
    pub usage_out: Hsla,
    /// The dictation capsule where the microphone was (voice.css `.dictation-capsule`,
    /// dictation.css): its ground and ink, its round buttons (cancel, stop, done, busy), the
    /// total, a failure's ground and inks, the pill buttons inside it (Riprova, Originale).
    pub capsule: Surface,
    pub capsule_ink: Hsla,
    pub capsule_cancel: Surface,
    pub capsule_cancel_hover: Paint,
    pub capsule_cancel_ink: Hsla,
    pub capsule_cancel_ink_hover: Hsla,
    pub capsule_stop: Surface,
    pub capsule_stop_hover: Hsla,
    pub capsule_stop_mark: Hsla,
    pub capsule_done: Hsla,
    pub capsule_done_ink: Hsla,
    pub capsule_busy: Hsla,
    pub capsule_total: Hsla,
    pub capsule_failed: Surface,
    pub capsule_failed_ink: Hsla,
    pub capsule_failed_icon: Hsla,
    pub capsule_failed_cancel: Hsla,
    pub capsule_failed_cancel_ink: Hsla,
    pub capsule_retry: Hsla,
    pub capsule_retry_hover: Hsla,
    pub capsule_retry_edge: Hsla,
    pub capsule_retry_ink: Hsla,
    pub capsule_review_edge: Hsla,
    pub capsule_review_ink: Hsla,
    /// Above the card: the chats that ask (orchestra.css `.composer-asks`), the running turn's
    /// changes (workspace-diff.css `.live-diff-pill`), a Bot at work (bots.css `.bot-working`),
    /// the message answered (bots.css `.composer-reply`).
    pub attention: Hsla,
    pub failure: Hsla,
    pub chip: Surface,
    pub chip_ink: Hsla,
    pub chip_ink_hover: Hsla,
    pub diff_added: Hsla,
    pub diff_removed: Hsla,
    pub working_ink: Hsla,
    pub working_glow: Hsla,
    pub reply_ground: Hsla,
    pub reply_ink: Hsla,
    pub light: bool,
}

/// model-picker.css: a provider's accent in the open picker (dark, light).
pub fn picker_accent(provider: &str, light: bool) -> Hsla {
    let hex = match (provider, light) {
        ("claude", false) => "#dda48a",
        ("claude", true) => "#ae5a32",
        ("codex", false) => "#bca7f0",
        ("codex", true) => "#5532ae",
        ("meta", _) => "#459cff",
        // OpenCode's mark is monochrome like Grok's: the same neutral accent.
        ("grok" | "opencode", false) => "#d5d4df",
        ("grok" | "opencode", true) => "#625f81",
        // Mistral's own orange (providers.ts `PRESETS` mistral: mark, light mark).
        ("mistral", false) => "#ff8205",
        ("mistral", true) => "#c94f00",
        ("antigravity", false) => "#adbadf",
        ("antigravity", true) => "#3f59a2",
        ("demo", false) => "#b9cdbf",
        ("demo", true) => "#5d8369",
        (_, false) => "#d5d4df",
        (_, true) => "#625f81",
    };
    super::css::color(hex).unwrap_or(gpui::transparent_black())
}

impl ComposerInk {
    pub(super) fn new(c: &Cascade, light: bool) -> Self {
        let joined = c.text(decl("", &["--s-run"], "separate", Same)).trim() == "joined";
        let paint = |d| {
            let text = c.text(d);
            super::css::paint(&text).unwrap_or(Paint::Solid(Hsla::transparent_black()))
        };
        let radius_text = c.text(decl("", &["--s-composer-radius", "--s-panel-radius"], "", Same));
        Self {
            joined,
            card: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-composer-bg", "--s-panel-bg"], "#1d1d1d", Chain("#f0f0f0")),
                border: Some(decl("border", &["--s-composer-border", "--s-panel-border"], "1px solid #303030", Chain("1px solid #dddddd"))),
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-composer-shadow", "--s-panel-shadow"], "0 0 0 1px #ffffff02 inset", Chain("0 0 0 1px #00000002 inset"))),
                radius: decl("", &["--s-composer-radius", "--s-panel-radius"], "23px", Same),
            }),
            card_radius: super::css::px(&radius_text),
            card_focus: c.color(decl("border-color", &["--s-composer-focus", "--s-panel-focus"], "#363636", Chain("#d7d7d7"))),
            text: c.color(decl("color", &["--text"], "#dedede", Is("#333333"))),
            placeholder: c.color(decl("color", &[], "#666666", Is("#999999"))),
            caret: c.color(decl("caret-color", &[], "#e5e5e5", Is("#1a1a1a"))),
            selection: c.color(decl("background", &[], "rgba(120, 150, 210, 0.35)", Is("rgba(70, 120, 220, 0.25)"))),
            model_ink: c.color(decl("color", &[], "#b6b6b6", Is("#494949"))),
            model_ink_hover: c.var("--text"),
            chevron: c.color(decl("color", &[], "#929292", Is("#6d6d6d"))),
            model_ground: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-run-bg", "--s-field-bg"], "transparent", Same),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-run-shadow", "--s-field-shadow"], "none", Same)),
                radius: decl("", &[], "15px", Same),
            }),
            model_hover: paint(decl("background", &["--s-run-bg-hover", "--s-field-bg-hover"], "#292929", Chain("#e4e4e4"))),
            run: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-run-bg", "--s-field-bg"], "#292929", Chain("#e4e4e4")),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-run-shadow", "--s-field-shadow"], "none", Same)),
                radius: decl("", &[], "15px", Same),
            }),
            run_hover: paint(decl("background", &["--s-run-bg-hover", "--s-field-bg-hover"], "#313131", Chain("#dcdcdc"))),
            run_ink: c.color(decl("color", &[], "#b6b6b6", Is("#494949"))),
            run_ink_hover: c.color(decl("color", &[], "#eeeeee", Is("#111111"))),
            run_chevron: c.color(decl("color", &[], "#8a8a8a", Mirror)),
            divider: c.color(decl("box-shadow", &["--s-divider-color"], "#0000004d", Same)),
            divider_light: c.color(decl("box-shadow", &[], "#ffffff08", Same)),
            full_access: c.color(decl("color", &[], "#ff873c", Is("#c25a12"))),
            pending: c.color(decl("background", &[], "#e0a44b", Is("#a26a12"))),
            button: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-button-bg"], "#292929", Chain("#e4e4e4")),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-button-shadow"], "none", Same)),
                radius: decl("", &["--s-button-radius"], "999px", Same),
            }),
            button_hover: paint(decl("background", &["--s-button-bg-hover"], "#292929", Chain("#e4e4e4"))),
            button_ink: c.color(decl("color", &[], "#8c8c8c", Is("#737373"))),
            primary: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-primary-bg"], "#e7e7e7", Chain("#181818")),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-primary-shadow"], "none", Same)),
                radius: decl("", &[], "999px", Same),
            }),
            primary_hover: paint(decl("background", &["--s-primary-bg-hover"], "#e7e7e7", Chain("#181818"))),
            primary_ink: c.color(decl("color", &["--s-primary-ink"], "#262626", Chain("#e7e7e7"))),
            mic: c.color(decl("color", &[], "#aaaaaa", Is("#555555"))),
            mic_hover: c.color(decl("color", &[], "#dddddd", Is("#222222"))),
            mic_ground: c.color(decl("background", &[], "#292929", Is("#e4e4e4"))),
            ring_ink: c.color(decl("color", &[], "#969696", Is("#696969"))),
            ring_ground: c.color(decl("background", &[], "#252525", Is("#e8e8e8"))),
            ring_ink_hover: c.color(decl("color", &[], "#bbbbbb", Is("#444444"))),
            ring_track: c.color(decl("stroke", &[], "#3c3c3c", Is("#d1d1d1"))),
            ring_fill: c.color(decl("stroke", &[], "#999999", Is("#666666"))),
            ring_high: c.color(decl("stroke", &[], "#f0b96f", Is("#90590f"))),
            ring_full: c.color(decl("stroke", &[], "#dd8176", Is("#892d22"))),
            tray: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-frame-bg"], "#161616", Chain("#f7f7f7")),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-frame-ringed"], "0 0 0 1px #303030", Chain("0 0 0 1px #dddddd"))),
                radius: decl("", &[], "19px", Same),
            }),
            tray_ink: c.color(decl("color", &[], "#fcfcfc", Is("#030303"))),
            tray_hover: c.color(decl("background", &[], "#292929", Is("#e4e4e4"))),
            preview_edge: c.color(decl("border-color", &[], "#292929", Is("#e4e4e4"))),
            preview_ground: c.color(decl("background", &[], "#191919", Is("#f4f4f4"))),
            file: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-card-bg"], "#242424", Mirror),
                border: Some(decl("border", &["--s-card-border"], "1px solid #383838", Mirror)),
                edge: None,
                shadow: None,
                radius: decl("", &["--s-card-radius"], "9px", Same),
            }),
            file_meta: c.color(decl("color", &[], "#868686", Mirror)),
            file_icon: c.color(decl("color", &[], "#929292", Mirror)),
            remove_ground: c.color(decl("background", &[], "#373737", Mirror)),
            remove_edge: c.color(decl("border-color", &[], "#4a4a4a", Mirror)),
            mention: c.color(decl("color", &[], "#8fb1dd", Is("#2c66b8"))),
            band: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-card-bg"], "#191919", Mirror),
                border: Some(decl("border", &["--s-card-border"], "1px solid #343434", Mirror)),
                edge: None,
                shadow: None,
                radius: decl("", &["--s-card-radius"], "16px", Same),
            }),
            band_ink: c.color(decl("color", &[], "#b2b2b2", Mirror)),
            queue_row: c.color(decl("background", &["--s-field-bg"], "#282828", Mirror)),
            queue_text: c.color(decl("color", &[], "#e3e3e3", Mirror)),
            queue_chip: c.color(decl("background", &[], "rgb(255 255 255 / 7%)", Is("rgb(0 0 0 / 6%)"))),
            queue_chip_hover: c.color(decl("background", &[], "rgb(255 255 255 / 11%)", Is("rgb(0 0 0 / 10%)"))),
            queue_icon_hover: c.color(decl("background", &[], "rgb(255 255 255 / 6%)", Is("rgb(0 0 0 / 5%)"))),
            queue_error: c.color(decl("color", &[], "#d6b488", Mirror)),
            notice_ground: c.color(decl("background", &[], "#392a25", Mirror)),
            notice_ink: c.color(decl("color", &[], "#edc3b6", Mirror)),
            approval_ground: c.color(decl("background", &[], "#1a1a18", Mirror)),
            picker: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-picker-bg", "--s-panel-bg"], "#1e1e20", Is("#ededef")),
                border: Some(decl("border", &["--s-picker-border", "--s-panel-border"], "1px solid #38363a", Chain("1px solid #d9d8dc"))),
                edge: None,
                shadow: Some(decl("box-shadow", &[], "0 12px 38px #00000055, 0 3px 8px #00000022", Same)),
                radius: decl("", &["--s-picker-radius", "--s-panel-radius"], "24px", Same),
            }),
            picker_text: c.color(decl("color", &[], "#f2eff4", Is("#181619"))),
            picker_row: c.color(decl("color", &[], "#dbd7df", Is("#242028"))),
            picker_row_hover: c.color(decl("background", &[], "#ffffff08", Is("#00000008"))),
            picker_caption: c.color(decl("color", &[], "#756d7e", Is("#898192"))),
            picker_track: c.color(decl("background", &[], "#2c2a2f", Is("#d6d6d9"))),
            picker_muted: c.color(decl("color", &[], "#938c99", Is("#6f6876"))),
            menu_heading: c.color(decl("color", &[], "#919191", Mirror)),
            menu_text: c.color(decl("color", &[], "#ececea", Mirror)),
            menu_row_hover: c.color(decl("background", &[], "rgb(255 255 255 / 6%)", Is("rgb(0 0 0 / 5%)"))),
            usage_ok: c.color(decl("color", &[], "#8f8795", Is("#766e7d"))),
            usage_low: c.color(decl("color", &[], "#e9b774", Is("#86590f"))),
            usage_out: c.color(decl("color", &[], "#e6978d", Is("#9a3b30"))),
            // voice.css: the light theme's rules are literals of their own, not the style's.
            capsule: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-field-bg"], "#181818", Is("#e9e9e9")),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-field-ringed"], "0 0 0 1px #303030 inset", Is("0 0 0 1px #d6d6d6 inset"))),
                radius: decl("", &[], "17px", Same),
            }),
            capsule_ink: c.color(decl("color", &[], "#e5e5e5", Is("#1f1f1f"))),
            capsule_cancel: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-button-bg"], "#262626", Is("#dcdcdc")),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-button-shadow"], "none", Same)),
                radius: decl("", &[], "13px", Same),
            }),
            capsule_cancel_hover: paint(decl("background", &["--s-button-bg-hover"], "#303030", Is("#d0d0d0"))),
            capsule_cancel_ink: c.color(decl("color", &[], "#a9a9a9", Is("#555555"))),
            capsule_cancel_ink_hover: c.color(decl("color", &[], "#e5e5e5", Is("#1f1f1f"))),
            capsule_stop: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-primary-bg"], "#e7e7e7", Is("#1f1f1f")),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-primary-shadow"], "none", Same)),
                radius: decl("", &[], "13px", Same),
            }),
            capsule_stop_hover: c.color(decl("background", &[], "#ffffff", Is("#000000"))),
            capsule_stop_mark: c.color(decl("background", &[], "#1d1d1d", Is("#f1f1f1"))),
            capsule_done: c.color(decl("background", &[], "#e7e7e7", Is("#1f1f1f"))),
            capsule_done_ink: c.color(decl("color", &[], "#1d1d1d", Is("#f1f1f1"))),
            capsule_busy: c.color(decl("color", &[], "#9a9a9a", Same)),
            capsule_total: c.color(decl("color", &[], "#cfcfcf", Is("#333333"))),
            capsule_failed: c.surface(SurfaceDecl {
                bg: decl("background", &[], "#261d1b", Is("#f3e3de")),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &[], "0 0 0 1px #4a302a inset", Is("0 0 0 1px #e3c7bf inset"))),
                radius: decl("", &[], "17px", Same),
            }),
            capsule_failed_ink: c.color(decl("color", &[], "#edc3b6", Is("#5a2a1d"))),
            capsule_failed_icon: c.color(decl("color", &[], "#e0897f", Is("#b5513f"))),
            capsule_failed_cancel: c.color(decl("background", &[], "#ffffff0d", Is("#0000000a"))),
            capsule_failed_cancel_ink: c.color(decl("color", &[], "#d9b3a8", Is("#7a4336"))),
            capsule_retry: c.color(decl("background", &[], "#ffffff14", Is("#ffffffb3"))),
            // The light rule outweighs `:hover`: only the dark pill lightens under the pointer.
            capsule_retry_hover: c.color(decl("background", &[], "#ffffff24", Is("#ffffffb3"))),
            capsule_retry_edge: c.color(decl("box-shadow", &[], "#ffffff1c", Is("#e0c4bc"))),
            capsule_retry_ink: c.color(decl("color", &[], "#ffffff", Is("#3a160c"))),
            capsule_review_edge: c.color(decl("box-shadow", &[], "#ffffff1c", Is("#d0d0d0"))),
            capsule_review_ink: c.color(decl("color", &[], "#ffffff", Is("#1f1f1f"))),
            attention: c.color(decl("color", &["--orchestra-attention"], "#e9b949", Is("#9a6500"))),
            failure: c.color(decl("color", &["--orchestra-failure"], "#f07171", Is("#c53b3b"))),
            chip: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-chip-bg", "--raised"], "#1d1d1d", Mirror),
                border: Some(decl("border", &["--s-chip-border"], "1px solid #303030", Mirror)),
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-chip-shadow"], "inset 0 1px 0 rgba(255, 255, 255, 0.06)", Is("inset 0 1px 0 rgb(0 0 0 / 0.06)"))),
                radius: decl("", &["--s-chip-radius"], "13px", Same),
            }),
            chip_ink: c.color(decl("color", &["--muted"], "#969696", Mirror)),
            chip_ink_hover: c.var("--text"),
            diff_added: c.color(decl("color", &["--diff-additions"], "#48a04d", Is("#4aa44f"))),
            diff_removed: c.color(decl("color", &["--diff-deletions"], "#ce4035", Is("#a93229"))),
            working_ink: c.color(decl("color", &[], "#8a8a8a", Is("#888888"))),
            working_glow: c.color(decl("color", &[], "#e0e0e0", Is("#272727"))),
            reply_ground: c.color(decl("background", &[], "#292929", Is("#ececec"))),
            reply_ink: c.color(decl("color", &[], "#9a9a9a", Is("#6b6b6b"))),
            light,
        }
    }

    /// The card's corners: the style's radius, else 28 on one line and 23 on its own row.
    pub fn radius(&self, compact: bool) -> f32 {
        self.card_radius.unwrap_or(if compact { 28. } else { 23. })
    }
}
