//! The window-wide layers the shell draws itself (overlay/): ⌘K's sheet (search-palette.css),
//! the dialogs (cx.css `.cx-dialog`, bots/panel.css `.is-danger`) and the image viewer
//! (media/image-viewer.css). Each is a declaration as its stylesheet writes it, evaluated by
//! the theme's cascade (theme.rs): the style's custom properties first (`--s-search-*`,
//! `--s-dialog-*`, then the panel family's), then the literal, mirrored in the light theme
//! where the generator mirrors that sheet (scripts/generate-light-theme.mjs lists
//! search-palette.css and cx.css; the viewer's sheet is not listed and stays dark), then the
//! colour theme.
use super::css::Shadow;
use super::theme::{Cascade, Light::*, Surface, SurfaceDecl, decl};
use gpui::Hsla;

/// ⌘K (search-palette.css `.glass-search`).
#[derive(Clone, Debug, PartialEq)]
pub struct SearchInk {
    /// The sheet: `--gs-tint` under the style's search or panel, its hairline, its shadows.
    pub sheet: Surface,
    /// Behind the sheet, over the whole window (`::backdrop`): never blurred.
    pub scrim: Hsla,
    /// How far what is beneath the sheet is blurred, in CSS pixels, and saturated
    /// (`backdrop-filter: blur(24px) saturate(1.05)`).
    pub blur: f32,
    pub saturate: f32,
    /// Rows at rest, the row in front and the field's text, labels and details, a match.
    pub text: Hsla,
    pub text_active: Hsla,
    pub muted: Hsla,
    pub matched: Hsla,
    /// The row in front and the filter in front (`--gs-highlight`), a filter under the pointer.
    pub highlight: Hsla,
    pub filter_hover: Hsla,
    /// The field: its placeholder, caret and selection, the rule under it, and the rule under
    /// the filters once the rows have scrolled.
    pub placeholder: Hsla,
    pub caret: Hsla,
    pub selection: Hsla,
    pub field_rule: Hsla,
    pub scrolled_rule: Hsla,
    /// A row's icon, a chat's dot at rest and in front.
    pub icon: Hsla,
    pub dot: Hsla,
    pub dot_active: Hsla,
    /// A shortcut's key: its ground and its letter.
    pub key: Hsla,
    pub key_text: Hsla,
    /// The foot: its rule, its ground, its words.
    pub foot_rule: Hsla,
    pub foot: Hsla,
    pub foot_text: Hsla,
    /// The thumb over the rows while they scroll.
    pub thumb: Hsla,
}

/// A dialog (cx.css `.cx-backdrop`, `.cx-dialog`, `.cx-dialog-actions`).
#[derive(Clone, Debug, PartialEq)]
pub struct DialogInk {
    pub sheet: Surface,
    pub scrim: Hsla,
    /// With the menus' glass (theme.css `body.glass-menus .cx-dialog`): how far what is beneath
    /// it is blurred; its fill is then the tint at its part of opacity.
    pub blur: Option<f32>,
    pub title: Hsla,
    pub body: Hsla,
    /// The field: its box at rest, its border with the keyboard, its selection.
    pub field: Surface,
    pub field_focus: Hsla,
    pub field_selection: Hsla,
    /// A button, under the pointer, and its words.
    pub button: Surface,
    pub button_hover: Hsla,
    pub button_text: Hsla,
    /// The one that confirms.
    pub primary: Hsla,
    pub primary_hover: Hsla,
    pub primary_text: Hsla,
    /// The one that destroys (`.is-danger`), and what went wrong (`.cx-field-error`).
    pub danger: Hsla,
    pub danger_text: Hsla,
    pub error: Hsla,
}

/// A confirmation (kit/confirm.rs): the composer's «Abilitare Accesso completo?» and the
/// window's dialogs are drawn with these, in the style's own materials: the signal's tile is
/// the well, «Annulla» the raised button, the one that confirms the pearl. Red is for what
/// destroys alone; amber stays on the signal.
#[derive(Clone, Debug, PartialEq)]
pub struct ConfirmInk {
    /// The title, the text beside the signal, the note that holds only now.
    pub title: Hsla,
    pub body: Hsla,
    pub note: Hsla,
    /// The signal: its tile, and its glyph for caution, for what destroys, for a plain choice.
    pub tile: Surface,
    pub caution: Hsla,
    pub danger: Hsla,
    pub neutral: Hsla,
    /// «Annulla»: its ground, its words, the veil under the pointer.
    pub cancel: Surface,
    pub cancel_ink: Hsla,
    pub cancel_veil: Hsla,
    /// The one that confirms.
    pub confirm: Surface,
    pub confirm_ink: Hsla,
    pub confirm_veil: Hsla,
    /// The one that destroys.
    pub destroy: Surface,
    pub destroy_ink: Hsla,
    pub destroy_veil: Hsla,
    /// The keyboard's ring round the capsule that has the focus.
    pub focus: Hsla,
}

impl ConfirmInk {
    fn new(c: &Cascade) -> Self {
        let own = |property, dark, light| c.color(decl(property, &[], dark, Is(light)));
        // A style that lights its pearl (Fumé) lights what destroys too; Flat keeps it plain.
        let lit = c.text(decl("", &["--s-primary-bg"], "", Same)).contains("gradient");
        let capsule = |bg, border, shadow| {
            c.surface(SurfaceDecl { bg, border: Some(border), edge: None, shadow: Some(shadow), radius: decl("", &[], "18px", Same) })
        };
        Self {
            title: own("color", "#f4f4f3", "#1b1b1b"),
            body: own("color", "#a9a9a8", "#585858"),
            // A step under the text, still 4.5 : 1 on the sheet in both modes.
            note: own("color", "#8f8f8e", "#636363"),
            tile: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-field-bg"], "#292929", Chain("#e4e4e4")),
                border: Some(decl("border", &["--s-field-border"], "0", Same)),
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-field-shadow"], "none", Same)),
                radius: decl("", &[], "8px", Same),
            }),
            // The composer's own amber («Accesso completo»): the same on the signal and the hand.
            caution: own("color", "#ff873c", "#c25a12"),
            danger: own("color", "#e8675f", "#c8443c"),
            neutral: own("color", "#a9a9a8", "#585858"),
            cancel: capsule(
                decl("background", &["--s-button-bg"], "#292929", Chain("#e4e4e4")),
                decl("border", &["--s-button-border"], "0", Same),
                decl("box-shadow", &["--s-button-shadow"], "none", Same),
            ),
            cancel_ink: own("color", "#f4f4f3", "#1b1b1b"),
            cancel_veil: if lit { own("background", "rgba(255, 255, 255, 0.045)", "rgba(255, 255, 255, 0.6)") } else { own("background", "rgba(255, 255, 255, 0.055)", "rgba(0, 0, 0, 0.035)") },
            confirm: capsule(
                decl("background", &["--s-primary-bg"], "#e7e7e7", Chain("#181818")),
                decl("border", &["--s-primary-border"], "0", Same),
                decl("box-shadow", &["--s-primary-shadow"], "none", Same),
            ),
            confirm_ink: c.color(decl("color", &["--s-primary-ink"], "#262626", Chain("#e7e7e7"))),
            confirm_veil: own("background", "rgba(0, 0, 0, 0.07)", "rgba(255, 255, 255, 0.1)"),
            destroy: if lit {
                capsule(
                    decl("background", &[], "linear-gradient(180deg,#dd4d45 0%,#c2362f 100%)", Is("linear-gradient(180deg,#d9483f 0%,#c0352e 100%)")),
                    decl("border", &[], "0", Same),
                    decl("box-shadow", &[], "inset 0 1px 0 rgba(255, 255, 255, 0.18), 0 1px 2px rgba(0, 0, 0, 0.45)", Is("inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 1px 2px rgba(0, 0, 0, 0.2)")),
                )
            } else {
                // bots/panel.css `.is-danger`: the same red in the light.
                capsule(decl("background", &[], "#cf2b35", Same), decl("border", &[], "0", Same), decl("box-shadow", &[], "none", Same))
            },
            destroy_ink: c.color(decl("color", &[], "#fff", Same)),
            destroy_veil: c.color(decl("background", &[], "rgba(0, 0, 0, 0.1)", Same)),
            focus: own("outline-color", "rgba(255, 255, 255, 0.55)", "rgba(0, 0, 0, 0.5)"),
        }
    }
}

/// The image viewer (media/image-viewer.css): dark in both modes, as the app's.
#[derive(Clone, Debug, PartialEq)]
pub struct ViewerInk {
    pub scrim: Hsla,
    pub text: Hsla,
    /// A control of the bar (`.iv-control`): the style's chip or Codex's elevated surface, its
    /// hairline and soft shadow; the veil over it under the pointer.
    pub control: Surface,
    pub control_hover: Hsla,
    /// The picture's hairline and shadow (`.iv-image`).
    pub picture_edge: Hsla,
    pub picture_shadow: Vec<Shadow>,
    /// «Immagine non disponibile» (`.iv-missing`).
    pub missing: Hsla,
    pub missing_text: Hsla,
}

/// Everything the window-wide layers are painted with, for one mode.
#[derive(Clone, Debug, PartialEq)]
pub struct OverlayInk {
    pub search: SearchInk,
    pub dialog: DialogInk,
    /// A confirmation's signal and capsules, wherever one is drawn (kit/confirm.rs).
    pub confirm: ConfirmInk,
    pub viewer: ViewerInk,
}

impl OverlayInk {
    /// `menus`: the menus' glass, its tint at its part of opacity and its blur (theme.rs
    /// `MenuGlass`), which `.cx-dialog` takes with the menus.
    pub(super) fn new(c: &Cascade, menus: Option<(Hsla, f32)>) -> Self {
        let color = |property, dark| c.color(decl(property, &[], dark, Mirror));
        let search = SearchInk {
            sheet: c.surface(SurfaceDecl {
                bg: decl("--gs-tint", &["--s-search-bg", "--s-panel-bg"], "rgb(22 22 22 / 84%)", Mirror),
                border: Some(decl("border", &["--s-search-border", "--s-panel-border"], "1px solid rgb(255 255 255 / 10%)", Mirror)),
                edge: None,
                shadow: Some(decl(
                    "box-shadow",
                    &["--s-search-shadow", "--s-panel-shadow"],
                    "0 20px 60px rgb(0 0 0 / 40%), 0 4px 12px rgb(0 0 0 / 24%), inset 0 1px 2px rgb(255 255 255 / 2%)",
                    Mirror,
                )),
                radius: decl("", &["--s-search-radius", "--s-panel-radius"], "16px", Same),
            }),
            // Translucent black: the generator keeps it (a scrim stays dark).
            scrim: color("--gs-scrim", "rgb(0 0 0 / 36%)"),
            blur: 24.,
            saturate: 1.05,
            text: color("--gs-text", "#b8b8b8"),
            text_active: color("--gs-text-active", "#eeeeee"),
            muted: color("--gs-muted", "#919191"),
            matched: color("--gs-match", "#75b8ff"),
            highlight: color("--gs-highlight", "rgb(255 255 255 / 6%)"),
            filter_hover: color("background", "rgb(255 255 255 / 3%)"),
            placeholder: color("color", "#535353"),
            caret: color("caret-color", "#d6d6d6"),
            selection: color("background", "#355579"),
            field_rule: color("border-bottom", "rgb(255 255 255 / 2.2%)"),
            scrolled_rule: color("border-bottom-color", "rgb(255 255 255 / 2%)"),
            icon: color("color", "#a0a0a0"),
            dot: color("background", "#343434"),
            dot_active: color("background", "#414141"),
            key: color("background", "rgb(255 255 255 / 5%)"),
            key_text: color("color", "#adadad"),
            foot_rule: color("border-top", "rgb(255 255 255 / 2.5%)"),
            foot: color("background", "rgb(255 255 255 / 0.5%)"),
            foot_text: color("color", "#606060"),
            thumb: color("background", "rgb(255 255 255 / 7%)"),
        };
        let mut sheet = c.surface(SurfaceDecl {
            bg: decl("background", &["--s-dialog-bg", "--s-panel-bg"], "#282928", Mirror),
            border: Some(decl("border", &["--s-dialog-border", "--s-panel-border"], "0", Same)),
            edge: None,
            shadow: Some(decl(
                "box-shadow",
                &["--s-dialog-shadow", "--s-panel-shadow"],
                "0 0 0 0.5px rgba(255, 255, 255, 0.16), 0 18px 48px rgba(0, 0, 0, 0.45)",
                Mirror,
            )),
            radius: decl("", &["--s-dialog-radius", "--s-panel-radius"], "16px", Same),
        });
        if let Some((tint, _)) = menus {
            // As the menus (theme.rs `glassed`): a rim has nowhere to go under `!important`.
            if sheet.rim.take().is_some() {
                sheet.border = Some((1., c.var("--tool-edge")));
            }
            sheet.fill = super::css::Paint::Solid(tint);
        }
        let dialog = DialogInk {
            sheet,
            scrim: color("background", "rgba(0, 0, 0, 0.45)"),
            blur: menus.map(|(_, blur)| blur),
            title: color("color", "#fafbfa"),
            body: color("color", "#b4b4b4"),
            field: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-field-bg"], "#1e1f1e", Mirror),
                border: Some(decl("border", &["--s-field-border"], "1px solid #444444", Mirror)),
                edge: None,
                shadow: None,
                radius: decl("", &["--s-field-radius"], "9px", Same),
            }),
            field_focus: color("border-color", "#6b6b6b"),
            field_selection: color("background", "#355579"),
            button: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-button-bg"], "#3a3a3a", Mirror),
                border: Some(decl("border", &["--s-button-border"], "0", Same)),
                edge: None,
                shadow: None,
                radius: decl("", &["--s-button-radius"], "9px", Same),
            }),
            button_hover: color("background", "#454545"),
            button_text: color("color", "#fafbfa"),
            primary: color("background", "#fafbfa"),
            primary_hover: color("background", "#e4e4e4"),
            primary_text: color("color", "#151515"),
            // bots/panel.css is not mirrored: the same red in the light.
            danger: c.color(decl("background", &[], "#cf2b35", Same)),
            danger_text: c.color(decl("color", &[], "#fff", Same)),
            error: color("color", "#ff5f57"),
        };
        let same = |property, dark| c.color(decl(property, &[], dark, Same));
        let viewer = ViewerInk {
            scrim: same("background", "rgba(0, 0, 0, 0.5)"),
            text: same("color", "#ececec"),
            control: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-chip-bg"], "#383838", Same),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &[], "0 0 0 0.5px rgba(255, 255, 255, 0.1), 0 8px 16px -4px rgba(0, 0, 0, 0.12)", Same)),
                radius: decl("", &[], "9999px", Same),
            }),
            control_hover: same("background", "rgba(255, 255, 255, 0.1)"),
            picture_edge: same("border", "rgba(255, 255, 255, 0.08)"),
            picture_shadow: super::css::shadows(&c.text(decl("box-shadow", &[], "0 12px 40px rgba(0, 0, 0, 0.35)", Same))),
            missing: same("background", "rgba(40, 40, 40, 0.9)"),
            missing_text: same("color", "#bdbdbd"),
        };
        Self { search, dialog, confirm: ConfirmInk::new(c), viewer }
    }
}
