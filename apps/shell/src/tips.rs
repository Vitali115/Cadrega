//! Tips on the chrome's controls (Tooltip.tsx): a box 34 high with the shortcut in a lighter
//! chip, 2.5 under its control, over it when there is no room below, or beside it 5 away
//! (the rail's 2). The first waits 300 ms; while one shows, or within 500 ms of it, the next
//! comes at once. A press hides it until the pointer leaves. The sidebar board's variant
//! (`data-tip-style="cc"`, with no shortcut): 12 to its sides, 36 high, its text to the left.
//!
//! Each is a popover (popover.rs), like the cards and menus: a page's layers lie over
//! everything the window draws, so a tip over the chat could only be another window. It
//! takes the theme's tip, glass included.
use crate::kit::Theme;
use crate::kit::elements::surface;
use crate::kit::text::{Type, Typeset};
use crate::popover::{self, Place as PopoverPlace};
use crate::shell::Shell;
use crate::sidebar::Placed;
use crate::sidebar::style::text_width;
use gpui::{
    AnyWindowHandle, App, AppContext, Bounds, Context, Pixels, InteractiveElement, IntoElement, MouseButton, ParentElement, Render, SharedString, StatefulInteractiveElement, Styled,
    Task, Window, div, point, prelude::FluentBuilder, px,
};
use std::collections::HashMap;
use std::time::{Duration, Instant};

const DELAY: Duration = Duration::from_millis(300);
const SKIP: Duration = Duration::from_millis(500);
const MARGIN: f32 = 8.;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Side {
    Below,
    Above,
    Left,
    Right,
}

/// What a control's tip says, and where.
#[derive(Clone, Debug, PartialEq)]
pub struct Tip {
    pub text: SharedString,
    pub keys: Option<SharedString>,
    pub side: Side,
    pub gap: f32,
    /// The sidebar board's variant (`data-tip-style="cc"`).
    pub board: bool,
    /// Reply metadata is local. A site never supplies a favicon or preview.
    reply: Option<(&'static str, SharedString)>,
}

impl Tip {
    pub fn new(text: impl Into<SharedString>) -> Self {
        Self { text: text.into(), keys: None, side: Side::Below, gap: 5., board: false, reply: None }
    }
    pub fn reply(mut self, icon: &'static str, heading: String) -> Self {
        self.reply = Some((icon, heading.into()));
        self
    }
    pub fn keys(mut self, keys: &'static str) -> Self {
        self.keys = Some(keys.into());
        self
    }
    pub fn side(mut self, side: Side) -> Self {
        self.side = side;
        self
    }
    pub fn gap(mut self, gap: f32) -> Self {
        self.gap = gap;
        self
    }
    pub fn board(mut self) -> Self {
        self.board = true;
        self
    }
    /// The board's look holds only without a shortcut (Tooltip.tsx).
    fn boarded(&self) -> bool {
        self.board && self.keys.is_none()
    }
}

#[derive(Default)]
pub struct Tips {
    open: Option<(String, AnyWindowHandle)>,
    waiting: Option<(String, Task<()>)>,
    quick_until: Option<Instant>,
    /// Pressed: no tip for it until the pointer leaves it.
    pressed: Option<String>,
    /// Where controls in windows of their own are (the divider's swap button), in the window's px.
    anchors: HashMap<String, Bounds<Pixels>>,
    /// A hover heard in another window, for the shell's next frame.
    asked: Vec<(String, Tip, bool)>,
    /// The tip that shows while the chrome moves (chrome_motion.rs): out of sight until it settles.
    held: Option<(String, Tip)>,
    /// What the tip in sight says, to hold it.
    last: Option<(String, Tip)>,
    /// Where its control was when it showed, for a control of the window's own (not one in
    /// a window of its own): it goes with it (chrome.rs, `popovers_follow`).
    placed_at: Option<Bounds<Pixels>>,
    /// The latest gesture a page could not take (`gesture_dropped`): the line's three seconds run
    /// from it.
    dropped_seq: u64,
}

/// The notice of input a page did not take (`gesture_dropped`).
pub const DROPPED: &str = "surface-dropped";

impl Tips {
    /// Every tip but the notice of input a page did not take, which goes by its own three
    /// seconds: a change of the window's stage (`popovers_stage`) is no reason to take it away.
    /// The switch whose keys it says were dropped ended a moment after, and closed it before it
    /// could be read (2026-11-18, the composer's renderer stopped 2 s at a switch).
    pub fn hide_but_dropped(&mut self, cx: &mut App) {
        if !self.stays_for_stage() {
            self.hide(cx);
        }
    }

    /// Whether the tip in sight (or held while the chrome moves) stays through a change of stage.
    fn stays_for_stage(&self) -> bool {
        self.shown().is_some_and(|(k, _)| k == DROPPED)
    }

    /// The tip in sight, held while the chrome moves, or none: for a check's script (script.rs).
    pub fn shown(&self) -> Option<(&str, &str)> {
        if let Some((k, _)) = self.open.as_ref() {
            return Some((k.as_str(), self.last.as_ref().filter(|(l, _)| l == k).map_or("", |(_, t)| t.text.as_ref())));
        }
        self.held.as_ref().map(|(k, t)| (k.as_str(), t.text.as_ref()))
    }

    /// Where a control drawn in a window of its own lies over the shell's.
    pub fn anchor(&mut self, key: &str, at: (f32, f32), size: (f32, f32)) {
        self.anchors.insert(format!("tip:{key}"), Bounds::new(point(px(at.0), px(at.1)), gpui::size(px(size.0), px(size.1))));
    }

    /// The pointer on or off a control in a window of its own: shown from the shell's window.
    pub fn ask(&mut self, key: &str, tip: Tip, hovered: bool) {
        self.asked.push((key.to_string(), tip, hovered));
    }

    pub fn hide(&mut self, cx: &mut App) {
        if crate::switches::check_typed().is_some() && self.shown().is_some_and(|(k, _)| k == DROPPED) {
            eprintln!("typed: notice hidden");
        }
        self.waiting = None;
        if let Some((_, handle)) = self.open.take() {
            popover::close(handle, cx);
            self.quick_until = Some(Instant::now() + SKIP);
        }
        if self.held.take().is_some() {
            self.quick_until = Some(Instant::now() + SKIP);
        }
    }

    /// The control the tip in sight is beside, and where it was then.
    pub fn shown_at(&self) -> Option<(String, Bounds<Pixels>)> {
        let (key, _) = self.open.as_ref()?;
        Some((format!("tip:{key}"), self.placed_at?))
    }

    /// Whether a tip shows, in sight or held while the chrome moves.
    fn showing(&self) -> bool {
        self.open.is_some() || self.held.is_some()
    }

    /// A tip's time ran out (the line for a gesture a page could not take): held while the chrome
    /// moves, it is forgotten, never shown after; whether it is the one in sight, for the caller to
    /// close it.
    fn expire(&mut self, key: &str) -> bool {
        if self.held.as_ref().is_some_and(|(k, _)| k == key) {
            self.held = None;
        }
        self.open.as_ref().is_some_and(|(k, _)| k == key)
    }
}

/// A control with its tip: the pointer on it shows the tip after the delay, a press hides it.
/// `key` names the control among the window's (its bounds are recorded under `tip:<key>`).
pub fn tipped(element: gpui::Stateful<gpui::Div>, key: impl Into<String>, tip: Tip, placed: &Placed, cx: &mut Context<Shell>) -> gpui::Stateful<gpui::Div> {
    let key = key.into();
    let (hover_key, press_key) = (key.clone(), key.clone());
    element
        .child(crate::sidebar::placed(placed, &format!("tip:{key}")))
        .on_hover(cx.listener(move |shell: &mut Shell, hovered: &bool, window, cx| shell.tip_hover(&hover_key, &tip, *hovered, window, cx)))
        .on_mouse_down(MouseButton::Left, cx.listener(move |shell: &mut Shell, _, _, cx| shell.tip_pressed(&press_key, cx)))
}

impl Shell {
    /// The hovers heard in other windows since the last frame.
    pub(crate) fn tips_asked(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        for (key, tip, hovered) in std::mem::take(&mut self.tips.asked) {
            cx.defer_in(window, move |shell, window, cx| shell.tip_hover(&key, &tip, hovered, window, cx));
        }
    }

    pub(crate) fn tip_hover(&mut self, key: &str, tip: &Tip, hovered: bool, window: &mut Window, cx: &mut Context<Self>) {
        let tips = &mut self.tips;
        if !hovered {
            if tips.pressed.as_deref() == Some(key) {
                tips.pressed = None;
            }
            if tips.waiting.as_ref().is_some_and(|(k, _)| k == key) {
                tips.waiting = None;
            }
            if tips.open.as_ref().is_some_and(|(k, _)| k == key) || tips.held.as_ref().is_some_and(|(k, _)| k == key) {
                tips.hide(cx);
            }
            return;
        }
        if tips.pressed.as_deref() == Some(key) || tips.open.as_ref().is_some_and(|(k, _)| k == key) || tips.held.as_ref().is_some_and(|(k, _)| k == key) {
            return;
        }
        let quick = tips.showing() || tips.quick_until.is_some_and(|t| Instant::now() < t);
        if let Some((_, handle)) = tips.open.take() {
            popover::close(handle, cx);
        }
        tips.held = None;
        if quick {
            tips.waiting = None;
            self.show_tip(key, tip, window, cx);
            return;
        }
        let (key, tip) = (key.to_string(), tip.clone());
        let task = cx.spawn_in(window, {
            let key = key.clone();
            async move |this, cx| {
                cx.background_executor().timer(DELAY).await;
                let _ = this.update_in(cx, |shell, window, cx| {
                    if shell.tips.waiting.as_ref().is_some_and(|(k, _)| *k == key) {
                        shell.tips.waiting = None;
                        if shell.tip_control_under_pointer(&key, window) {
                            shell.show_tip(&key, &tip, window, cx);
                        }
                    }
                });
            }
        });
        self.tips.waiting = Some((key, task));
    }

    pub(crate) fn tip_pressed(&mut self, key: &str, cx: &mut Context<Self>) {
        // A press hides it without starting the hover's quick window.
        self.tips.waiting = None;
        if let Some((_, handle)) = self.tips.open.take() {
            popover::close(handle, cx);
        }
        self.tips.held = None;
        self.tips.quick_until = None;
        self.tips.pressed = Some(key.to_string());
    }

    /// The chrome sets off: the tip that shows goes out of sight until it settles, still showing
    /// (the next comes at once), as `#shell.switching .tip` hides the app's.
    pub(crate) fn tips_hold(&mut self, cx: &mut App) {
        if let Some((key, handle)) = self.tips.open.take() {
            popover::close(handle, cx);
            self.tips.held = self.tips.last.clone().filter(|(k, _)| *k == key);
        }
    }

    /// The chrome has settled: the tip held meanwhile shows, by its control where it is now, if the
    /// pointer is still on it.
    pub(crate) fn tips_release(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some((key, tip)) = self.tips.held.take().filter(|(key, _)| self.tip_control_under_pointer(key, window)) {
            self.show_tip(&key, &tip, window, cx);
        }
    }

    /// Whether the pointer is still on the control a tip waits for, as it was drawn last: a wait or
    /// a motion moves controls under a pointer at rest, and GPUI tells hovers on moves only
    /// (`sidebar::pointer_on`). A control in a window of its own (`Tips::anchor`) is its window's
    /// to say.
    fn tip_control_under_pointer(&self, key: &str, window: &Window) -> bool {
        crate::sidebar::pointer_on(&self.sidebar.placed, &format!("tip:{key}"), window.mouse_position()) != Some(false)
    }

    /// A press, a key or text a page did not take: made for a state it has left, the helper dropped
    /// it rather than replay it on what the page shows now (`surface.dropped`); text the page
    /// refused for another chat, or took in no field; a replacement the page refused for certain;
    /// or a key the shell could give to nobody (shell.rs `key_dropped`). A key is never lost in
    /// silence. The person hears it in one calm line by the page (where the composer sits when the
    /// page is placed nowhere at that instant), in a tip's own popover (no new kind of window),
    /// for three seconds after the last gesture lost; it goes by itself, and a change of the
    /// window's stage does not take it away. No sound. A replacement whose answer never came
    /// (`unanswered`) is said otherwise: it may have been applied, so the person is asked to look,
    /// not to do it again.
    pub(crate) fn gesture_dropped(&mut self, id: &str, gesture: &str, window: &mut Window, cx: &mut Context<Self>) {
        crate::shell::pano_measure::dropped(id, gesture);
        const KEY: &str = DROPPED;
        self.surfaces.trace.say(|| format!("Shell: {id}: a {gesture} was not delivered: made for a state the page has left"));
        // A replacement whose answer never came may have been applied: never «do it again».
        let text = if gesture == "unanswered" { cadrega_i18n::t("shell.header.thePageDidntRespondCheck") } else { cadrega_i18n::t("shell.header.thePageWasntRespondingTry") };
        // The same line in sight: renewed, its three seconds from now (a gesture lost while it
        // shows is said by it). Else a new one (before 2026-11-17 none for 4 s after the last,
        // so a gesture lost in the second after a line went said nothing).
        let in_sight = self.tips.shown().is_some_and(|(k, t)| k == KEY && t == text);
        if in_sight && crate::switches::check_typed().is_some() {
            eprintln!("typed: notice renewed ({id}, {gesture})");
        }
        if !in_sight {
            // At the page, or, placed nowhere at that instant (a key given to nobody, a page in a
            // passing state), where the composer sits: said all the same, never in silence.
            let at = match self.surfaces.placed(id) {
                Some(place) => {
                    let (x, y, w, h) = place.shown();
                    (x + w / 2. - 1., y + h * 0.4)
                }
                None => (self.frame.width / 2. - 1., self.frame.height - 72.),
            };
            self.tips.anchor(KEY, at, (2., 2.));
            // A tip in sight goes first: its window is closed, not left without a handle.
            if let Some((_, handle)) = self.tips.open.take() {
                popover::close(handle, cx);
            }
            self.show_tip(KEY, &Tip::new(text).side(Side::Below), window, cx);
        }
        self.tips.dropped_seq += 1;
        let seq = self.tips.dropped_seq;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_millis(3000)).await;
            let _ = this.update(cx, |shell, cx| {
                // In sight, or held while the chrome moves: its time is over, unless a later
                // gesture renewed it.
                if shell.tips.dropped_seq == seq && shell.tips.expire(KEY) {
                    shell.tips.hide(cx);
                }
            });
        })
        .detach();
    }

    fn show_tip(&mut self, key: &str, tip: &Tip, window: &mut Window, cx: &mut Context<Self>) {
        // While the chrome moves it waits, out of sight, for the end.
        if self.chrome_motion.moving() {
            if key == DROPPED && crate::switches::check_typed().is_some() {
                eprintln!("typed: notice shown (held while the chrome moves)");
            }
            self.tips.held = Some((key.to_string(), tip.clone()));
            return;
        }
        let at = format!("tip:{key}");
        let placed = self.sidebar.placed.borrow().get(&at).copied();
        let Some(anchor) = placed.or(self.tips.anchors.get(&at).copied()) else {
            if key == DROPPED && crate::switches::check_typed().is_some() {
                eprintln!("typed: notice not shown: no anchor");
            }
            return;
        };
        let (x, y, w, h) = popover::edges(anchor);
        let (tw, th, one_line) = size(tip, window, &self.theme);
        let viewport = window.viewport_size();
        let (vw, vh) = (f32::from(viewport.width), f32::from(viewport.height));
        let mut side = tip.side;
        if side == Side::Below && y + h + 2.5 + th > vh - MARGIN {
            side = Side::Above;
        } else if side == Side::Above && y - 2.5 - th < MARGIN {
            side = Side::Below;
        }
        let (left, top) = match side {
            Side::Left => (x - tip.gap - tw, y + h / 2. - th / 2.),
            Side::Right => (x + w + tip.gap, y + h / 2. - th / 2.),
            Side::Above => (x + w / 2. - tw / 2., y - 2.5 - th),
            Side::Below => (x + w / 2. - tw / 2., y + h + 2.5),
        };
        let left = (left.min(vw - MARGIN - tw).max(MARGIN) * 2.).round() / 2.;
        let top = (top.min(vh - MARGIN - th).max(MARGIN) * 2.).round() / 2.;
        let view = TipView { tip: tip.clone(), theme: self.theme.clone(), one_line };
        let place = PopoverPlace { at: (left, top), size: (tw, th), interactive: false, glass: self.theme.glass.menus.map(|g| g.blur) };
        if let Some(handle) = popover::open(window, place, cx, |_, cx| cx.new(|_| view)) {
            self.tips.open = Some((key.to_string(), handle));
            self.tips.last = Some((key.to_string(), tip.clone()));
            self.tips.placed_at = placed;
            if key == DROPPED && crate::switches::check_typed().is_some() {
                eprintln!("typed: notice shown");
            }
        } else if key == DROPPED && crate::switches::check_typed().is_some() {
            eprintln!("typed: notice not shown: its window did not open");
        }
    }
}

/// The tip's box: its text and its shortcut's chip, its padding and border (cx.css `.tip`,
/// chrome.css `.tip.cc-tip`), long texts wrapped at 400 (the board's 300); whether it is one line.
fn size(tip: &Tip, window: &Window, theme: &Theme) -> (f32, f32, bool) {
    if let Some((icon, heading)) = &tip.reply {
        let inset = 2. * theme.tip.inset();
        let limit = (f32::from(window.viewport_size().width) - 24.).clamp(100., 310.);
        let icons = if *icon == "globe" { 52. } else { 20. };
        let head = text_width(window, heading, Type::META, theme.font) + icons;
        let body = text_width(window, &tip.text, REPLY_TITLE, theme.font);
        let width = (head.max(body) + 26. + inset + SLACK).ceil().min(limit);
        let room = width - 26. - inset;
        let lines = crate::composer::picker::shaped_lines(&tip.text, 14., room - SLACK, theme.font, window);
        let height = (45. + inset + 20. * lines as f32).min(f32::from(window.viewport_size().height) - 24.);
        return (width, height, lines == 1);
    }
    let text = text_width(window, &tip.text, Type::MENU, theme.font);
    let keys = tip.keys.as_ref().map(|k| text_width(window, k, Type::MENU, theme.font));
    fit(text, keys, tip.boarded(), theme.tip.inset())
}

/// A tip's text wider than this wraps (the board's: 300).
const MOST: f32 = 400.;
const BOARD_MOST: f32 = 300.;
/// The room a line of text is given past its measure: the shaper's rounding and the chip's own
/// pixels never push a one-line tip onto two lines in a box measured for one.
const SLACK: f32 = 6.;
/// The shortcut's chip: the gap before it, its padding, and the 8 it hangs past the tip's padding.
const KEYS_GAP: f32 = 10.5;
const KEYS_PAD: f32 = 8.;
const KEYS_HANG: f32 = 8.;

/// The box of a tip `text` wide, with a shortcut `keys` wide, boarded or not, in a border
/// `border` thick: its width, its height and whether its text is one line (drawn unwrapped).
fn fit(text: f32, keys: Option<f32>, boarded: bool, border: f32) -> (f32, f32, bool) {
    let (pad_x, pad_y, most) = if boarded { (12., 7., BOARD_MOST) } else { (14., 6., MOST) };
    let keys = keys.map_or(0., |k| KEYS_GAP + k + 2. * KEYS_PAD - KEYS_HANG);
    let room = most - 2. * (pad_x + border) - keys;
    let one_line = text + SLACK <= room;
    let lines = if one_line { 1. } else { (text / room.max(1.)).ceil().max(2.) };
    let line = if one_line { text + SLACK } else { room };
    let width = (line + keys + 2. * (pad_x + border)).ceil();
    let height = (lines * 20. + 2. * (pad_y + border)).max(34.);
    (width, height, one_line)
}

const REPLY_TITLE: Type = Type { size: 14., ..Type::CARD_TITLE };

struct TipView {
    tip: Tip,
    theme: Theme,
    /// Its text fits one line (`fit`): drawn unwrapped, never cut above and below.
    one_line: bool,
}

impl Render for TipView {
    fn render(&mut self, _: &mut Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
        let (t, tip) = (&self.theme, &self.tip);
        let border = t.tip.inset();
        let board = tip.boarded();
        if let Some((name, heading)) = &tip.reply {
            let glyph = |name| crate::kit::assets::icon(name).size(px(15.)).color(t.muted);
            return surface(&t.tip, t.corners)
                .size_full().overflow_hidden().rounded(px(12.))
                .px(px(13. + border)).pt(px(11. + border))
                .text_color(t.menu.text)
                .child(div().flex().items_center().gap(px(5.)).mb(px(4.))
                    .typeset(Type::META.line(18.), t.font).text_color(t.muted)
                    .child(glyph(*name))
                    .child(div().flex_1().min_w_0().truncate().child(heading.clone()))
                    .when(*name == "globe", |d| d.child(glyph("cxArrowUpRight"))))
                .child(div().typeset(REPLY_TITLE, t.font).child(tip.text.clone()));
        }
        surface(&t.tip, t.corners)
            .size_full()
            .flex()
            .items_center()
            .when(!board, |d| d.justify_center().gap(px(10.5)).px(px(14. + border)).py(px(6. + border)))
            .when(board, |d| d.px(px(12. + border)).py(px(7. + border)))
            .typeset(Type::MENU, t.font)
            .text_color(t.menu.text)
            .child(div().min_w_0().when(!board, |d| d.text_center()).when(self.one_line, |d| d.flex_none().whitespace_nowrap()).child(tip.text.clone()))
            .when_some(tip.keys.clone(), |d, keys| {
                d.child(div().flex_none().h(px(20.)).mr(px(-8.)).px(px(8.)).rounded(px(6.)).bg(t.menu.key).text_color(t.menu.text).child(keys))
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "surface-dropped";

    /// Copied from the review of ad9c253e (review-tests/run-tips.py), on the real `Tips`: its
    /// harness ran the expiry's closure on a stand-in; here the closure's decision is `expire`
    /// (the closure closes the tip in sight when it says so, which needs a window).
    #[test]
    fn a_notice_held_during_chrome_motion_must_also_expire() {
        // show_tip stores held instead of open while chrome_motion.moving().
        let mut tips = Tips { held: Some((KEY.into(), Tip::new("La pagina non rispondeva: ripeti il gesto."))), ..Default::default() };
        let in_sight = tips.expire(KEY);
        // Otherwise tips_release opens the old notice after motion, with its only timer already gone.
        assert!(tips.held.is_none(), "expired notice remains held and will reopen indefinitely after movement");
        assert!(!in_sight, "nothing to close");
    }

    #[test]
    fn the_notice_of_dropped_input_stays_through_a_change_of_stage_and_other_tips_do_not() {
        // The composer's renderer stopped 2 s at a switch: the keys typed were dropped and said, and
        // the switch's own end, a moment later, closed the notice before it was read (2026-11-18).
        let tips = Tips { held: Some((DROPPED.into(), Tip::new("La pagina non rispondeva: ripeti il gesto."))), ..Default::default() };
        assert!(tips.stays_for_stage());
        let tips = Tips { held: Some(("tb-usage".into(), Tip::new("Usage"))), ..Default::default() };
        assert!(!tips.stays_for_stage());
        assert!(!Tips::default().stays_for_stage());
    }

    /// The full view's way out, and the arrow back beside the chat with its shortcut, are one line
    /// each: measured for one, drawn unwrapped, with room to spare (they once wrapped in a box
    /// measured for one line, cut above and below). Widths as the menu's 13 pt face gives them,
    /// and wider, for a larger face.
    #[test]
    fn the_full_views_tips_are_one_line_and_never_wrap() {
        for border in [0., 1.] {
            for scale in [1., 1.15] {
                // «Ripristina la visualizzazione affiancata» ≈ 258, «⇧⌘F» ≈ 31.
                let (w, h, one) = fit(258. * scale, Some(31. * scale), false, border);
                assert!(one && h == 34., "{scale} {border}: {w}×{h}");
                let (pad, keys) = (2. * (14. + border), 10.5 + 31. * scale + 16. - 8.);
                assert!(w >= 258. * scale + keys + pad + SLACK - 1e-3, "room past its measure");
                // «Esci dalla visualizzazione completa» ≈ 228, no shortcut.
                let (_, h, one) = fit(228. * scale, None, false, border);
                assert!(one && h == 34., "{scale} {border}");
            }
        }
        // A long text still wraps, measured for its lines.
        let (w, h, one) = fit(900., None, false, 1.);
        assert!(!one && w <= MOST && h == 3. * 20. + 2. * 7.);
        // The board keeps its 300.
        assert!(!fit(290., None, true, 0.).2);
    }

    #[test]
    fn an_unrelated_tip_held_or_in_sight_is_left_alone() {
        let mut tips = Tips { held: Some(("tb-usage".into(), Tip::new("Usage"))), ..Default::default() };
        assert!(!tips.expire(KEY));
        assert!(tips.held.is_some());
    }
}
