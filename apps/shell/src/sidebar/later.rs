//! «Per dopo» in the native sidebar (docs/sidebar.md «Per dopo», docs/shell.md «Per dopo»): the
//! third view's groups and its rows' second line, the switch's third button, the chat menus'
//! entries, and the exit a chat takes when the person brings it in front after its reminder.
//! What is saved, in what groups and order, with which words, is crates/sidebar's (its later.rs,
//! the TypeScript's twin); this draws it with the sidebar's own pieces: Activity's row, its group
//! headers, its clock, its menus. Version 1 is this Mac's chats only: a paired Computer's row
//! offers none of it and never wears the bookmark.
use super::menu::{Entry, Item};
use super::merged::{self, Item as ListItem, Source};
use super::rows::{Ctx, Second};
use super::style::metrics::{end as em, later as lm};
use super::{Event, Ink};
use crate::shell::Shell;
use cadrega_core_client::{Conversation, SidebarGroupBy, SidebarState, SidebarView};
use cadrega_sidebar::{ActivityTime, Inputs, LATER_GROUPS, LaterCount, LaterKept, SidebarOp, SidebarStop, later_due, later_groups, later_of, later_pick, later_presets, later_time};
use gpui::{Context, ParentElement, Styled, div, px};
use std::collections::HashMap;

/// What the lists show: one of the switch's stops, or one of the menu's other groupings. The
/// third view is a flag over the grouping kept under it (`view.later`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Shown {
    pub group_by: SidebarGroupBy,
    pub later: bool,
}

impl Shown {
    pub fn of(view: &SidebarView) -> Self {
        Shown { group_by: view.group_by, later: view.later }
    }

    /// Its place left to right: the switch's three stops, then the menu's other groupings in the
    /// menu's order (the side a slide comes in from).
    pub fn rank(self) -> usize {
        if self.later {
            return 2;
        }
        match self.group_by {
            SidebarGroupBy::Project => 0,
            SidebarGroupBy::Status => 1,
            SidebarGroupBy::Date => 3,
            SidebarGroupBy::Provider => 4,
            SidebarGroupBy::None => 5,
        }
    }

    /// `state` showing it (the list leaving during a slide is drawn from it).
    pub fn applied(self, state: &SidebarState) -> SidebarState {
        let mut shown = state.clone();
        shown.view.group_by = self.group_by;
        shown.view.later = self.later;
        shown
    }
}

/// Whether this window offers «Per dopo» at all: not a window on another Computer, whose core
/// takes only pins and archives from afar (docs/connect.md; the pages hide it there too, App.tsx
/// `remoteComputer`). Without it: no third stop nor button, no bookmark, no menu entries, no take.
pub(crate) fn offered() -> bool {
    crate::core::window().is_none()
}

/// The switch's stops this window offers, left to right.
pub(crate) fn stops(offered: bool) -> Vec<SidebarStop> {
    cadrega_sidebar::SIDEBAR_STOPS.into_iter().filter(|s| offered || *s != SidebarStop::Later).collect()
}

/// One step of the switch or the swipe (`sidebar_step`), among the stops this window offers.
pub(crate) fn step(view: &SidebarView, direction: i8, offered: bool) -> Option<SidebarStop> {
    cadrega_sidebar::sidebar_step(view, direction).filter(|s| offered || *s != SidebarStop::Later)
}

/// The arrangement as this window shows it: without «Per dopo» where it is not offered, the
/// grouping kept under the flag (another window of that Computer may have shown it).
pub(crate) fn shown(state: &SidebarState, offered: bool) -> std::borrow::Cow<'_, SidebarState> {
    if offered || !state.view.later {
        return std::borrow::Cow::Borrowed(state);
    }
    let mut shown = state.clone();
    shown.view.later = false;
    std::borrow::Cow::Owned(shown)
}

/// The view as this window shows it (`shown`): what the switch, the swipe, the slide, «Organizza
/// chat» and the reader read, never the raw arrangement.
pub(crate) fn shown_view(state: Option<&SidebarState>, offered: bool) -> SidebarView {
    state.map(|s| shown(s, offered).view.clone()).unwrap_or_default()
}

/// What this window sends of `op`, `raw` being the arrangement as its core keeps it: on another
/// Computer (not `offered`) nothing it does changes that Computer's «Per dopo» (its own window may
/// show it): a grouping keeps the flag as it is there, and «Ripristina impostazioni predefinite»
/// gives it back after the reset. Here, `op` as it is.
pub(crate) fn keeping(op: SidebarOp, raw: &SidebarState, offered: bool) -> Vec<SidebarOp> {
    if offered {
        return vec![op];
    }
    let flag = raw.view.later;
    match op {
        SidebarOp::SetView { view } if view.later.is_some() || view.group_by.is_some() => {
            vec![SidebarOp::SetView { view: cadrega_sidebar::ViewPatch { later: Some(flag), ..view } }]
        }
        SidebarOp::ResetView if flag => vec![SidebarOp::ResetView, SidebarOp::SetView { view: cadrega_sidebar::ViewPatch { later: Some(true), ..Default::default() } }],
        op => vec![op],
    }
}

/// Whether the list is Projects' (folders and decks): the grouping by project with the third view off.
pub(crate) fn by_project(view: &SidebarView) -> bool {
    view.group_by == SidebarGroupBy::Project && !view.later
}

/// Whether «Organizza chat» shows grouping `g` as the one in use: none while «Per dopo» is shown
/// (choosing one leaves it, SidebarViewMenu.tsx).
pub(crate) fn grouping_shown(view: &SidebarView, g: SidebarGroupBy) -> bool {
    view.group_by == g && !view.later
}

/// Whether a group of the list is one of the third view's (one list, this Mac's: its key is its id).
pub(crate) fn is_group(key: &str) -> bool {
    LATER_GROUPS.iter().any(|g| g.id() == key)
}

/// The third view's groups as the list's (`cadrega_sidebar::later_groups` over this Mac's chats,
/// with the view's filter and the rows kept while in front): none while this Mac is not listed
/// (the Computer filter shows another).
pub(crate) fn groups<'a>(sources: &'a [Source<'a>], kept: &'a [LaterKept], now: f64) -> Vec<merged::Group<'a>> {
    let Some((on, source)) = sources.iter().enumerate().find(|(_, s)| s.computer.is_here()) else { return Vec::new() };
    let inputs = Inputs { conversations: source.conversations, state: &source.state, directory: source.directory, attention: &source.attention, pull_requests: source.pull_requests, now, held: source.held, asked: &source.asked };
    later_groups(&inputs, kept)
        .into_iter()
        .map(|g| merged::Group {
            key: g.id.id().to_string(),
            id: g.id.id().to_string(),
            on: None,
            label: g.id.label().to_string(),
            cwd: None,
            chats: g.rows.iter().map(|r| ListItem { on, chat: r.chat }).collect(),
            forks: HashMap::new(),
        })
        .collect()
}

/// A third view's row's second line: the person's note, or the project's name (`project`), and
/// its reminder's phrase (`later_time`: «saved 5d», «tomorrow 9:00», amber «now»; a row kept
/// while in front says what it said then and wakes nothing). No bookmark: every row is saved.
/// None for a row of any other group.
pub(crate) fn second(group: &str, item: ListItem, project: &str, x: &Ctx) -> Option<Second> {
    if !is_group(group) {
        return None;
    }
    let id = item.chat.id.as_str();
    let (later, taken) = match later_of(&x.sources[item.on].state, id) {
        Some(saved) => (saved, None),
        None => x.kept.iter().find(|k| k.later.id == id).map(|k| (&k.later, Some(k.taken)))?,
    };
    let time = later_time(later, x.now, taken);
    let note = later.note.clone().filter(|n| !n.is_empty());
    Some(Second {
        note: note.is_some(),
        name: note.unwrap_or_else(|| project.to_string()),
        time: ActivityTime { short: time.text.clone(), text: time.text, amber: time.amber, next: time.next.unwrap_or(f64::INFINITY) },
        later: None,
    })
}

/// Nothing saved yet. The menu hint is the only next step.
pub(crate) fn empty(ink: &Ink) -> gpui::Div {
    super::sidebar_empty_view(ink, "inline/later-empty", empty_label(), empty_how_label())
}

/// What the third view says when it lists nothing (D6, docs/sidebar.md «Per dopo»): with nothing
/// saved at all, «Niente per dopo», filter or no filter; with saved chats the filters leave out,
/// the filter's own sentence.
pub(crate) fn says_empty(saved: usize) -> bool {
    saved == 0
}

/// The empty view's words.
pub(crate) fn empty_label() -> &'static str { cadrega_i18n::t("shell.sidebar.nothingSavedForLater") }
pub(crate) fn empty_how_label() -> &'static str { cadrega_i18n::t("shell.sidebar.useAChatsMenu") }

/// The switch's third button's key (where it is drawn, its tip, a scene's press).
pub(crate) const SWITCH: &str = "sb-later";

/// The switch's third button's default word (matching «Projects» and «Activity»).
pub(crate) fn label() -> &'static str { cadrega_i18n::t("shell.sidebar.later") }

/// Widths in the header's flex row, inside the sidebar margins. The pill and the
/// actual buttons use the same measured widths, including on the way between views.
pub(super) struct Header {
    pub tabs: [f32; 3],
    pub gap: f32,
    pub tool: f32,
    pub filter: bool,
    pub compact: bool,
    pub tight: bool,
    pub font: f32,
}

pub(super) const TOOL_GAP: f32 = 2.;
pub(super) const ROW_GAP: f32 = 4.;
pub(super) const INSET: f32 = 2.;

/// Only a wide header with full labels offers Organizza chat. Drop it before
/// tightening the tabs. At minimum width keep the reminder dot and the spoken count.
pub(super) fn fit_header(
    available: f32, titles: bool, projects: bool, offered: bool,
    mut measure: impl FnMut(f32, bool, bool) -> [f32; 3],
) -> Header {
    let n = if offered { 3. } else { 2. };
    let actions = if projects { 2. } else { 1. };
    for (compact, filter, tool, font) in [
        (false, true, 32., 15.), (false, false, 32., 15.), (false, false, 28., 15.),
        (true, false, 26., 15.), (true, false, 24., 13.), (true, false, 24., 12.),
    ] {
        if filter && available < 380. { continue; }
        let tight = font < 15.;
        let (pad, gap) = if tight { (2., 2.) } else if titles { (3., 8.) } else { (5., 2.) };
        let buttons = actions + if filter { 1. } else { 0. };
        let room = available - INSET - ROW_GAP - buttons * tool - (buttons - 1.) * TOOL_GAP - (n - 1.) * gap;
        let mut tabs = measure(font, compact, tight).map(|w| w.ceil() + pad * 2.);
        if !offered {
            tabs[2] = 0.;
        }
        let needed = tabs.iter().sum::<f32>();
        if switch_compact(room, needed) {
            if font > 12. {
                continue;
            }
            // Even a custom face wider than the bundled fonts stays in the tabs' share.
            let scale = ((room - tabs[2]) / (tabs[0] + tabs[1])).clamp(0., 1.);
            tabs[0] *= scale;
            tabs[1] *= scale;
        }
        return Header { tabs, gap, tool, filter, compact, tight, font };
    }
    unreachable!()
}

fn switch_compact(available: f32, needed: f32) -> bool {
    needed > available
}

/// The switch's third button, inside its padding: by default the word «Later» (no count) and
/// the amber dot while a reminder has come; in compact mode (narrow sidebar), the bookmark at
/// the words' ink, how many are saved (nothing written when none), and the amber dot
/// (sidebar.css `.sb-view-later`).
pub(crate) fn switch_content(count: LaterCount, compact: bool, words: crate::kit::text::Type, ink: &Ink) -> gpui::Div {
    use crate::kit::text::Typeset;
    switch_parts(count, compact).into_iter().fold(div().flex().items_center(), |d, (part, before)| {
        let part = match part {
            SwitchPart::Label => div().typeset(words, ink.t.font).child(label()),
            SwitchPart::Bookmark => super::end::glyphs::BOOKMARK.inherited(lm::H),
            SwitchPart::Number(n) => {
                let mut number = div().typeset(words, ink.t.font).child(n.to_string());
                number.text_style().get_or_insert_with(Default::default).font_features = Some(super::end::tabular());
                number
            }
            SwitchPart::Dot => div().flex_none().size(px(lm::DOT)).rounded_full().bg(ink.k.amber),
        };
        d.child(part.ml(px(before)))
    })
}

/// How wide `switch_content` is: what the pill and the slide between stops measure (the same parts).
pub(crate) fn switch_width(count: LaterCount, compact: bool, words: crate::kit::text::Type, window: &gpui::Window, font: crate::kit::fonts::UiFont) -> f32 {
    switch_parts(count, compact)
        .into_iter()
        .map(|(part, before)| {
            before
                + match part {
                    SwitchPart::Label => super::style::text_width(window, label(), words, font),
                    SwitchPart::Bookmark => super::end::glyphs::BOOKMARK.width(lm::H),
                    SwitchPart::Number(n) => figures_width(window, &n.to_string(), words, font),
                    SwitchPart::Dot => lm::DOT,
                }
        })
        .sum()
}

/// A part of the switch's third button.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum SwitchPart {
    Label,
    Bookmark,
    Number(usize),
    Dot,
}

/// The third button's parts, each with its air before it (sidebar.css `.sb-view-later`):
/// by default the word «Later» (no count); when space is tight (`compact`), the bookmark and
/// at `--sb-fr-gap-in` how many are saved (nothing when none); in both modes, at
/// `--sb-later-dot-gap` the amber dot while a reminder has come. Both its drawing and its
/// width read them.
pub(crate) fn switch_parts(count: LaterCount, compact: bool) -> Vec<(SwitchPart, f32)> {
    let mut parts = if compact {
        let mut p = vec![(SwitchPart::Bookmark, 0.)];
        if count.saved > 0 {
            p.push((SwitchPart::Number(count.saved), em::GAP_IN));
        }
        p
    } else {
        vec![(SwitchPart::Label, 0.)]
    };
    if count.due > 0 {
        parts.push((SwitchPart::Dot, lm::DOT_GAP));
    }
    parts
}

/// `text` in tabular figures, as the count is set.
fn figures_width(window: &gpui::Window, text: &str, kind: crate::kit::text::Type, ui: crate::kit::fonts::UiFont) -> f32 {
    let mut f = gpui::font(ui.family(kind.tracking));
    f.weight = kind.weight;
    f.fallbacks = ui.fallbacks();
    f.features = super::end::tabular();
    let run = gpui::TextRun { len: text.len(), font: f, color: gpui::Hsla::default(), background_color: None, underline: None, strikethrough: None };
    f32::from(window.text_system().shape_line(text.to_string().into(), px(kind.size), &[run], None).width)
}

/// What the switch's third button says to a screen reader beside its name, as the pages say it
/// (Sidebar.tsx `laterWords`): «8 chat salvate, 2 promemoria arrivati».
pub(crate) fn switch_said(count: LaterCount) -> String {
    let chats = match count.saved {
        0 => cadrega_i18n::t("shell.sidebar.noSavedChats").to_string(),
        1 => cadrega_i18n::t("shell.sidebar.1SavedChat").to_string(),
        n => cadrega_i18n::tf("shell.sidebar.savedChats", &[("n", &(n).to_string())]),
    };
    match count.due {
        0 => chats,
        1 => cadrega_i18n::tf("shell.sidebar.1ReminderDue", &[("chats", &(chats).to_string())]),
        d => cadrega_i18n::tf("shell.sidebar.remindersDue", &[("chats", &(chats).to_string()), ("d", &(d).to_string())]),
    }
}

/// What a saved chat's bookmark says (SidebarEnd.tsx `EndLater`).
pub(crate) fn sign_said(due: bool) -> &'static str {
    if due { cadrega_i18n::t("shell.sidebar.laterReminderDue") } else { cadrega_i18n::t("shell.sidebar.savedForLater") }
}

/// The switch's three buttons for a screen reader, each pressed as the pointer presses it:
/// Projects, Activity, and «Per dopo» with how many are saved. `state`: the arrangement as this
/// window shows it (`shown`).
pub(crate) fn switch_nodes(ax: &crate::accessibility::Accessibility<Shell>, state: &SidebarState, conversations: &[Conversation], now: f64) {
    use crate::accessibility::{Node, Region, Role};
    let at = cadrega_sidebar::sidebar_stop(&state.view);
    let count = cadrega_sidebar::later_count(conversations, state, now);
    for stop in stops(offered()) {
        let (key, label) = match stop {
            SidebarStop::Projects => ("sb-projects", cadrega_i18n::t("shell.sidebar.projects")),
            SidebarStop::Activity => ("sb-activity", cadrega_i18n::t("shell.sidebar.activity")),
            SidebarStop::Later => (SWITCH, cadrega_i18n::t("shell.sidebar.savedForLater")),
        };
        let node = Node::<Shell>::new(key, Role::Button, label).region(Region::Sidebar).parent("sidebar").selected(at == Some(stop)).on_press(move |shell: &mut Shell, _, cx| {
            let Some(model) = shell.model.as_ref() else { return };
            if let Some(op) = shell.sidebar.switch_stop(model, stop) {
                shell.sidebar_event(Event::Arrange(op), cx);
            }
        });
        ax.node(if stop == SidebarStop::Later { node.value(switch_said(count)) } else { node });
    }
}

/// The overlay's layers that take «Scegli…»'s day and time and «Nota…»'s line: the pages' own
/// forms (LaterDialog.tsx), opened as «Rinomina» opens its dialog.
pub(crate) const WHEN_LAYER: &str = "later.when";
pub(crate) const NOTE_LAYER: &str = "later.note";

/// «Per dopo» in a chat's menus (ChatMenu.tsx `laterItems`): «Per dopo» or «Togli da Per dopo»;
/// «Ricordamelo ›», the shared presets at `now` with their time on the right, then «Scegli…»;
/// «Nota…» on a saved chat. None for a chat that cannot be saved (`cadrega_sidebar::can_save_later`,
/// the one rule of what «Per dopo» lists: not a Bot, a group, an archived chat, a chat an agent
/// started that is no row), nor in a window on another Computer (its core takes only pins and
/// archives from afar). A preset picked stands for what it showed: its moment
/// is taken at the press (`later_pick`). Each op carries the moment of the press.
pub(crate) fn entries(c: &Conversation, state: &SidebarState, now: f64, remote: bool) -> Vec<Entry> {
    if remote || !cadrega_sidebar::can_save_later(c, state) {
        return Vec::new();
    }
    let id = c.id.clone();
    let saved = later_of(state, &id).is_some();
    let save = {
        let id = id.clone();
        Item::new(if saved { cadrega_i18n::t("shell.sidebar.removeFromLater") } else { cadrega_i18n::t("shell.sidebar.savedForLater") })
            .glyph(if saved { "cxBookmarkFilled" } else { "cxBookmark" })
            .on(move |shell, _, cx| {
                let at = shell.now();
                shell.sidebar_event(Event::Arrange(SidebarOp::LaterChat { id: id.clone(), later: !saved, at }), cx);
            })
    };
    let presets = later_presets(now);
    let mut times: Vec<Entry> = presets
        .iter()
        .map(|p| {
            let (id, preset, shown) = (id.clone(), p.id.clone(), presets.clone());
            Item::new(p.label.clone())
                .shortcut(p.when.clone())
                .on(move |shell, _, cx| match preset_pressed(&shown, &preset, &id, shell.now()) {
                    Ok(op) => shell.sidebar_event(Event::Arrange(op), cx),
                    // Its time passed while the menu stayed open: said as a refusal is.
                    Err(words) => {
                        shell.sidebar.notice = Some((None, words.into()));
                        cx.notify();
                    }
                })
                .entry()
        })
        .collect();
    times.push(Entry::Separator);
    times.push(Item::new(cadrega_i18n::t("shell.sidebar.choose")).says(layer(WHEN_LAYER, &id)).entry());
    let mut out = vec![save.entry(), Item::new(cadrega_i18n::t("shell.sidebar.remindMe")).glyph("cxClock").submenu(times).entry()];
    if saved {
        out.push(Item::new(cadrega_i18n::t("shell.sidebar.note")).glyph("cxNote").says(layer(NOTE_LAYER, &id)).entry());
    }
    out
}

/// What a preset whose time passed while the menu stayed open says (ChatMenu.tsx's words).
#[cfg(test)]
pub(crate) const PASSED: &str = "Quell'ora è passata. Scegline un'altra.";
pub(crate) fn passed() -> &'static str { cadrega_i18n::t("shell.sidebar.thatTimeHasPassedPick") }

/// A preset of «Ricordamelo ›» pressed at `at` (`shown`: the rows the menu showed): the reminder
/// it stands for (`later_pick`), or the words that say its time has passed.
pub(crate) fn preset_pressed(shown: &[cadrega_sidebar::LaterPreset], preset: &str, id: &str, at: f64) -> Result<SidebarOp, &'static str> {
    later_pick(shown, preset, at).map(|until| SidebarOp::RemindChat { id: id.to_string(), until: Some(until), at }).ok_or(passed())
}

/// One of the overlay's layers for a chat.
fn layer(kind: &str, id: &str) -> Event {
    Event::Overlay(serde_json::json!({ "kind": kind, "args": { "conversationId": id } }))
}

/// `menu` with `later` right after its «Fissa» / «Rimuovi dai fissati» (known by its glyph,
/// `cxPin`, the one both menus give it), or at its end when it has none.
pub(crate) fn after_pin(mut menu: Vec<Entry>, later: Vec<Entry>) -> Vec<Entry> {
    let at = menu.iter().position(|e| matches!(e, Entry::Item(i) if i.glyph.as_ref().is_some_and(|g| *g == "cxPin"))).map_or(menu.len(), |i| i + 1);
    menu.splice(at..at, later);
    menu
}

/// The «came to the front» exit (docs/sidebar.md «Per dopo»), one rule for both builds: the
/// PERSON brought a chat in front whose reminder HAD COME at that moment, and stayed. Asked only on
/// the person's own roads (`Shell::later_brought`: a row pressed, the moveset's landing, the
/// Panoramica's choice, a page's link, the search or the notch's «Apri», a started chat pressed
/// with ⌘), never when a chat comes in front by itself (a paired Computer's chat leaving, the
/// window's first chat, a restored launch, a page an agent shows); armed with that reminder's
/// moment (`armed_until`), or not at all. After `HELD_REST` presented (the rest the held chats use
/// for a walk that passes through) it is sent only if that chat is still in front and that same
/// reminder (the same `until`) is still come (`take_op`): a reminder that comes while its chat is
/// already in front, during the wait or after, is never taken by road; one put off meanwhile, nor
/// a chat the walk only passes through or the person leaves first. Pure: the held clock (ms) is
/// given, the one wake to arm answered.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Taking {
    /// The chat asked, the one in front when it was asked, its reminder's moment then, and since
    /// when it is presented.
    asked: Option<(String, String, f64, Option<f64>)>,
}

impl Taking {
    /// The person brought `chat` in front, from `front` (the chat in front then, "" for none);
    /// `until`: its reminder's moment if it had come then (`armed_until`), else nothing is armed.
    pub fn ask(&mut self, chat: &str, front: &str, until: Option<f64>) {
        self.asked = until.filter(|_| !chat.is_empty()).map(|until| (chat.to_string(), front.to_string(), until, None));
    }

    /// One presented frame with `front` in front, at `now`: the chat to take now with the reminder
    /// it was armed for, and when to wake to look again.
    pub fn step(&mut self, front: &str, now: f64) -> (Option<(String, f64)>, Option<f64>) {
        let Some((chat, from, until, since)) = self.asked.as_mut() else { return (None, None) };
        if front == chat.as_str() {
            let since = *since.get_or_insert(now);
            if now - since >= cadrega_sidebar::HELD_REST {
                let taken = (chat.clone(), *until);
                self.asked = None;
                return (Some(taken), None);
            }
            return (None, Some(since + cadrega_sidebar::HELD_REST));
        }
        // Still on the way (the switch brings it), or gone: the person moved on, or the front
        // went elsewhere by itself.
        if since.is_none() && front == from.as_str() {
            return (None, None);
        }
        self.asked = None;
        (None, None)
    }
}

/// The reminder's moment a road arms the take with (`Taking::ask`): the chat's, if it had come at
/// `now`, the moment the person brought it, in a window that offers «Per dopo».
pub(crate) fn armed_until(state: Option<&SidebarState>, chat: &str, now: f64, offered: bool) -> Option<f64> {
    let later = later_of(state.filter(|_| offered)?, chat)?;
    later.until.filter(|_| later_due(later, now))
}

/// The op the take sends for `taken` (`Taking::step`: the chat and the reminder it was armed for),
/// at `now` on the sidebar's clock: only in a window that offers «Per dopo», with a document, while
/// that same reminder (the same `until`) is still the chat's and still come.
pub(crate) fn take_op(taken: Option<(&str, f64)>, state: Option<&SidebarState>, now: f64, offered: bool) -> Option<SidebarOp> {
    let ((id, until), state) = (taken?, state?);
    let same = later_of(state, id).and_then(|l| l.until) == Some(until);
    (offered && same && until <= now).then(|| SidebarOp::TakeLater { id: id.to_string(), at: now })
}

/// The held rows' entries (`LaterHeld::kept`, stepped on the held clock) with the moment each was
/// taken said on the sidebar's clock, which their phrase and group read: `held_now` and
/// `sidebar_now` are the same instant on each.
pub(crate) fn kept_on(kept: Vec<LaterKept>, held_now: f64, sidebar_now: f64) -> Vec<LaterKept> {
    kept.into_iter().map(|k| LaterKept { taken: sidebar_now - (held_now - k.taken), ..k }).collect()
}

/// The instant the switch's amber dot wakes at for `next` (ms on the sidebar's clock, read at
/// `now`, `instant_now` the same instant): one instant per `next` (`armed` keeps it), so arming it
/// again at every draw, as the window's wakes ask (refresh.rs `ambient_in`), adds no timer; none
/// with nothing to come, or once that instant has passed and `next` has not moved (a fixture's
/// clock standing still: nothing to wait for). The instant kept is the monotonic clock's, which the
/// window's timers count and which stands still while the Mac sleeps, so it is armed again from the
/// wall clock read now (as Activity's clock, `rows::wake_at`, does) when the wall clock is found
/// ahead of it (a sleep, a clock set forward: the dot comes at its time, not a sleep late) and when
/// it has passed with the wall clock moved but `next` not yet come (a clock set back).
pub(crate) fn dot_wake(armed: &std::cell::Cell<Option<DotArm>>, next: Option<f64>, now: f64, instant_now: std::time::Instant) -> Option<std::time::Instant> {
    let Some(next) = next else {
        armed.set(None);
        return None;
    };
    let fresh = instant_now + crate::refresh::wait_ms(next - now)?;
    let at = match armed.get() {
        Some(arm) if arm.next == next && arm.at > instant_now && fresh + WALL_AHEAD >= arm.at => arm.at,
        Some(arm) if arm.next == next && arm.at <= instant_now && arm.read == now => arm.at,
        _ => {
            armed.set(Some(DotArm { next, read: now, at: fresh }));
            fresh
        }
    };
    (at > instant_now).then_some(at)
}

/// The dot's wake as armed: for which moment (`next`), the sidebar's clock read then, and the
/// instant on the monotonic clock.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct DotArm {
    next: f64,
    read: f64,
    at: std::time::Instant,
}

/// How far the wall clock may run ahead of the monotonic one before a wake armed on the latter is
/// armed again (a draw's own jitter is well under it; a sleep or a clock set forward is over it).
const WALL_AHEAD: std::time::Duration = std::time::Duration::from_secs(1);

/// The wake slot of the take's rest (`Taking`).
pub(crate) const TAKE_WAKE: &str = "later-take";
/// The wake slot of the switch's amber dot.
pub(crate) const DOT_WAKE: &str = "later-dot";

impl Shell {
    /// The person brought `front` in front by one of their own roads (`Taking`).
    pub(crate) fn later_brought(&mut self, front: &crate::front::Front) {
        let chat = front.here_chat().unwrap_or_default().to_string();
        let from = self.current.here_chat().unwrap_or_default().to_string();
        let until = armed_until(self.model.as_ref().and_then(|m| m.sidebar.as_ref()), &chat, self.now(), offered());
        self.sidebar.later_taking.ask(&chat, &from, until);
    }

    /// The take, once the chat in front is presented (`Shell::see_front`): its rest on the held
    /// clock, the wake to come back when it ends, the op when it has.
    pub(crate) fn take_later_in_front(&mut self, window: &gpui::Window, cx: &mut Context<Self>) {
        let front = self.current.here_chat().unwrap_or_default().to_string();
        let held_now = self.sidebar.held_now();
        let (taken, wake) = self.sidebar.later_taking.step(&front, held_now);
        if let Some(at) = wake {
            crate::refresh::ambient_in(window, cx, TAKE_WAKE, self.sidebar.held_instant(at), |_: &mut Shell, cx| cx.notify());
        }
        let state = self.model.as_ref().and_then(|m| m.sidebar.as_ref());
        if let Some(op) = take_op(taken.as_ref().map(|(id, until)| (id.as_str(), *until)), state, self.now(), offered()) {
            self.sidebar_event(Event::Arrange(op), cx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadrega_core_client::Later;

    fn saved(id: &str, until: Option<f64>) -> Later {
        Later { id: id.into(), at: 1_000., until, note: None }
    }
    fn state(later: Vec<Later>) -> SidebarState {
        SidebarState { later, ..SidebarState::default() }
    }

    #[test]
    fn the_menu_offers_per_dopo_after_fissa_and_the_note_only_on_a_saved_chat() {
        let chat: Conversation = serde_json::from_value(serde_json::json!({ "id": "c", "title": "c", "cwd": "/w", "provider": "codex", "state": "completed", "updatedAt": 1 })).unwrap();
        let words = |entries: &[Entry]| -> Vec<String> {
            entries.iter().map(|e| match e { Entry::Separator => "—".into(), Entry::Item(i) if !i.submenu.is_empty() => format!("{} ›", i.label), Entry::Item(i) => i.label.to_string() }).collect()
        };
        let now = 1_764_590_400_000.;
        let plain = entries(&chat, &SidebarState::default(), now, false);
        assert_eq!(words(&plain), ["Per dopo", "Ricordamelo ›"]);
        let Entry::Item(remind) = &plain[1] else { panic!() };
        // The shared presets, a separator, «Scegli…».
        let presets = later_presets(now);
        assert_eq!(remind.submenu.len(), presets.len() + 2);
        assert!(matches!(&remind.submenu[presets.len()], Entry::Separator));
        assert!(matches!(&remind.submenu[presets.len() + 1], Entry::Item(i) if i.label == "Scegli…"));
        assert!(remind.submenu.iter().zip(&presets).all(|(e, p)| matches!(e, Entry::Item(i) if i.label == p.label && i.shortcut.as_ref().is_some_and(|w| *w == p.when))));
        let with = state(vec![saved("c", None)]);
        assert_eq!(words(&entries(&chat, &with, now, false)), ["Togli da Per dopo", "Ricordamelo ›", "Nota…"]);
        // An archived chat, a Bot, a window on another Computer: none.
        assert!(entries(&chat, &SidebarState { archived: vec!["c".into()], ..SidebarState::default() }, now, false).is_empty());
        assert!(entries(&chat, &SidebarState::default(), now, true).is_empty());
        // Spliced right after «Fissa», wherever it stands in the menu (the header's has Rinomina first).
        let menu = vec![Item::new("Rinomina").glyph("cxPencil").entry(), Item::new("Fissa").glyph("cxPin").entry(), Entry::Separator, Item::new("Archivia").entry()];
        assert_eq!(words(&after_pin(menu, plain)), ["Rinomina", "Fissa", "Per dopo", "Ricordamelo ›", "—", "Archivia"]);
    }

    #[test]
    fn the_switchs_number_is_said_in_the_pages_words() {
        let count = |saved, due| LaterCount { saved, due, next: None };
        assert_eq!(switch_said(count(0, 0)), "Nessuna chat salvata");
        assert_eq!(switch_said(count(1, 0)), "1 chat salvata");
        assert_eq!(switch_said(count(8, 0)), "8 chat salvate");
        assert_eq!(switch_said(count(8, 1)), "8 chat salvate, 1 promemoria arrivato");
        assert_eq!(switch_said(count(8, 2)), "8 chat salvate, 2 promemoria arrivati");
    }

    fn chat(id: &str, more: serde_json::Value) -> Conversation {
        let mut v = serde_json::json!({ "id": id, "title": id, "cwd": "/w", "provider": "codex", "state": "completed", "updatedAt": 1 });
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        serde_json::from_value(v).unwrap()
    }

    /// D2: the menus offer «Per dopo» by the one rule of what «Per dopo» lists (`can_save_later`).
    #[test]
    fn the_menus_offer_per_dopo_only_for_a_chat_per_dopo_can_list() {
        let now = 1_764_590_400_000.;
        let none = SidebarState::default();
        assert!(!entries(&chat("c", serde_json::json!({})), &none, now, false).is_empty());
        // A Bot, a group, an archived chat, a chat an agent started that is no row: none.
        assert!(entries(&chat("b", serde_json::json!({ "bot": { "name": "B" } })), &none, now, false).is_empty());
        assert!(entries(&chat("g", serde_json::json!({ "group": { "members": [], "createdBy": "b", "budget": 1 } })), &none, now, false).is_empty());
        assert!(entries(&chat("a", serde_json::json!({})), &SidebarState { archived: vec!["a".into()], ..SidebarState::default() }, now, false).is_empty());
        let started = chat("s", serde_json::json!({ "orchestra": { "parent": "p", "root": "p", "depth": 1, "key": "k", "context": "new", "shown": false } }));
        assert!(started.is_hidden_started());
        assert!(entries(&started, &none, now, false).is_empty());
        // In a window on another Computer, whose chats every row there is: none.
        assert!(entries(&chat("c", serde_json::json!({})), &none, now, true).is_empty());
    }

    /// A take of the shell's whole: a road at `brought` (sidebar clock) armed by what the
    /// document said then, the frames presented at `frames` (held clock, front), the document at
    /// each frame (`docs`, by held time: the last one at or before it), the ops sent.
    fn takes(brought: f64, chat: &str, from: &str, at_bring: &SidebarState, frames: &[(&str, f64)], docs: &[(f64, &SidebarState)]) -> Vec<SidebarOp> {
        let mut t = Taking::default();
        t.ask(chat, from, armed_until(Some(at_bring), chat, brought, true));
        let mut ops = Vec::new();
        for &(front, held) in frames {
            let doc = docs.iter().rev().find(|(at, _)| *at <= held).map_or(at_bring, |(_, d)| *d);
            // The sidebar's clock runs with the held one from the bring.
            let now = brought + held;
            if let Some(op) = take_op(t.step(front, held).0.as_ref().map(|(id, until)| (id.as_str(), *until)), Some(doc), now, true) {
                ops.push(op);
            }
        }
        ops
    }

    const REST: f64 = cadrega_sidebar::HELD_REST;

    /// The rule, case 1: the reminder had come when the person brought the chat in front → taken
    /// after the rest, once.
    #[test]
    fn a_reminder_come_before_the_bring_is_taken_after_the_rest() {
        let s = state(vec![saved("a", Some(5_000.))]);
        let ops = takes(10_000., "a", "x", &s, &[("x", 0.), ("a", 50.), ("a", 50. + REST - 1.), ("a", 50. + REST), ("a", 2_000.)], &[]);
        assert_eq!(ops, vec![SidebarOp::TakeLater { id: "a".into(), at: 10_000. + 50. + REST }]);
    }

    /// Case 2: the reminder comes DURING the wait (not come at the bring) → not taken by road.
    #[test]
    fn a_reminder_that_comes_during_the_wait_is_not_taken() {
        let s = state(vec![saved("a", Some(10_100.))]);
        assert_eq!(armed_until(Some(&s), "a", 10_000., true), None);
        assert!(takes(10_000., "a", "x", &s, &[("a", 0.), ("a", REST), ("a", 2_000.)], &[]).is_empty());
        // Nor after the wait, the chat still in front.
        assert!(takes(10_000., "a", "x", &s, &[("a", 0.), ("a", 60_000.)], &[]).is_empty());
    }

    /// Case 3: the reminder is put off during the wait (another window, the island) → not taken.
    #[test]
    fn a_reminder_put_off_during_the_wait_is_not_taken() {
        let s = state(vec![saved("a", Some(5_000.))]);
        let off = state(vec![saved("a", Some(10_000. + 3_600_000.))]);
        assert!(takes(10_000., "a", "x", &s, &[("a", 0.), ("a", 100.), ("a", REST)], &[(100., &off)]).is_empty());
        // Taken away and saved again with another come time: not the same reminder either.
        let again = state(vec![saved("a", Some(9_000.))]);
        assert!(takes(10_000., "a", "x", &s, &[("a", 0.), ("a", REST)], &[(10., &again)]).is_empty());
    }

    /// Case 4: the front changes during the wait → not taken (nor when the chat comes back by itself).
    #[test]
    fn a_front_that_changes_during_the_wait_takes_nothing() {
        let s = state(vec![saved("a", Some(5_000.))]);
        assert!(takes(10_000., "a", "x", &s, &[("a", 0.), ("y", 100.), ("a", 200.), ("a", 200. + REST)], &[]).is_empty());
        // The walk passing through: the next step's road asks for the next chat.
        let mut t = Taking::default();
        t.ask("a", "x", Some(5_000.));
        t.step("a", 0.);
        t.ask("b", "a", None);
        assert_eq!(t.step("a", REST), (None, None));
    }

    /// Case 5: the same chat brought twice → one op.
    #[test]
    fn the_same_chat_brought_twice_is_taken_once() {
        let s = state(vec![saved("a", Some(5_000.))]);
        let mut t = Taking::default();
        let mut doc = s.clone();
        let mut ops = Vec::new();
        for (held, ask) in [(0., true), (100., true), (100. + REST, false), (200. + REST, true), (200. + 2. * REST, false)] {
            if ask {
                t.ask("a", "a", armed_until(Some(&doc), "a", 10_000. + held, true));
            }
            if let Some(op) = take_op(t.step("a", held).0.as_ref().map(|(id, until)| (id.as_str(), *until)), Some(&doc), 10_000. + held, true) {
                cadrega_sidebar::apply(&mut doc, &op);
                ops.push(op);
            }
        }
        assert_eq!(ops.len(), 1, "{ops:?}");
    }

    #[test]
    fn a_chat_that_comes_in_front_by_itself_is_never_taken() {
        // The window's first chat, a restored launch, a paired Computer's chat leaving and the
        // walk's next coming in its place, a page an agent shows: no road of the person's asked.
        let mut t = Taking::default();
        for (front, now) in [("first", 0.), ("restored", 10.), ("", 20.), ("next-after-paired", 30.), ("shown-by-agent", 40.)] {
            assert_eq!(t.step(front, now), (None, None));
            assert_eq!(t.step(front, now + 1_000.), (None, None));
        }
        // Asked from X; another chat comes by itself instead: cancelled, and the chat asked coming
        // later by itself is not taken.
        t.ask("a", "x", Some(5_000.));
        assert_eq!(t.step("other", 0.), (None, None));
        assert_eq!(t.step("a", 1_000.), (None, None));
        assert_eq!(t.step("a", 5_000.), (None, None));
    }

    #[test]
    fn the_take_is_armed_and_sent_only_in_a_window_that_offers_per_dopo() {
        let s = state(vec![saved("a", Some(5_000.)), saved("n", None)]);
        assert_eq!(armed_until(Some(&s), "a", 10_000., true), Some(5_000.));
        // Saved without a time, not saved, no document, another Computer: nothing armed.
        assert_eq!(armed_until(Some(&s), "n", 10_000., true), None);
        assert_eq!(armed_until(Some(&s), "z", 10_000., true), None);
        assert_eq!(armed_until(None, "a", 10_000., true), None);
        assert_eq!(armed_until(Some(&s), "a", 10_000., false), None);
        assert_eq!(take_op(Some(("a", 5_000.)), Some(&s), 10_000., true), Some(SidebarOp::TakeLater { id: "a".into(), at: 10_000. }));
        assert_eq!(take_op(Some(("a", 5_000.)), None, 10_000., true), None);
        assert_eq!(take_op(None, Some(&s), 10_000., true), None);
        assert_eq!(take_op(Some(("a", 5_000.)), Some(&s), 10_000., false), None);
    }

    #[test]
    fn a_kept_row_says_its_moment_on_the_sidebars_clock() {
        // Taken 300 ms ago on the held clock: 300 ms before the sidebar's now, whatever either reads.
        let kept = vec![LaterKept { later: saved("a", Some(5_000.)), taken: 700. }];
        assert_eq!(kept_on(kept, 1_000., 1_796_000_000_000.)[0].taken, 1_796_000_000_000. - 300.);
    }

    /// R3: the amber dot's wake is one instant per moment, armed again at each draw without a timer.
    #[test]
    fn the_dots_wake_is_one_instant_per_moment() {
        let armed = std::cell::Cell::new(None);
        let i0 = std::time::Instant::now();
        let first = dot_wake(&armed, Some(10_000.), 4_000., i0).unwrap();
        assert_eq!(first, i0 + std::time::Duration::from_millis(6_000));
        // Drawn again later: the same instant, not a new one.
        assert_eq!(dot_wake(&armed, Some(10_000.), 4_100., i0 + std::time::Duration::from_millis(100)), Some(first));
        // Its instant passed and the moment did not move (a clock standing still): nothing more.
        assert_eq!(dot_wake(&armed, Some(10_000.), 4_000., i0 + std::time::Duration::from_secs(7)), None);
        // Another moment: another instant; nothing to come: nothing.
        assert!(dot_wake(&armed, Some(20_000.), 4_000., i0).is_some_and(|at| at != first));
        assert_eq!(dot_wake(&armed, None, 4_000., i0), None);
    }

    /// SLEEP: the window's timers count the monotonic clock, which stands still while the Mac
    /// sleeps. Armed for a reminder two hours away, the Mac sleeping an hour (the wall clock an hour
    /// on, the monotonic one a second): drawn on waking, the dot's wake is armed again for the hour
    /// left, not the two the old instant still says. A reminder that came during the sleep is
    /// another `next` (or none): drawn on waking, the dot is there at once (the count reads the wall).
    #[test]
    fn after_a_sleep_the_dots_wake_is_armed_again_from_the_wall_clock() {
        let armed = std::cell::Cell::new(None);
        let (i0, hour) = (std::time::Instant::now(), 3_600_000.);
        let before = dot_wake(&armed, Some(2. * hour), 0., i0).unwrap();
        assert_eq!(before, i0 + std::time::Duration::from_secs(7_200));
        let woke = i0 + std::time::Duration::from_secs(1);
        let after = dot_wake(&armed, Some(2. * hour), hour, woke).unwrap();
        assert_eq!(after, woke + std::time::Duration::from_secs(3_600));
        // Drawn again a moment later: that instant, no new timer.
        assert_eq!(dot_wake(&armed, Some(2. * hour), hour + 200., woke + std::time::Duration::from_millis(200)), Some(after));
        // The reminder came during the sleep: the count's `next` is the following one, or none.
        assert!(dot_wake(&armed, Some(5. * hour), 3. * hour, woke).is_some());
        assert_eq!(dot_wake(&armed, None, 3. * hour, woke), None);
    }

    /// The wall clock set back half an hour: the instant armed comes half an hour early; drawn
    /// then, with the reminder still half an hour away on the wall, it is armed again for it.
    #[test]
    fn a_clock_set_back_arms_the_dots_wake_again_when_it_comes_early() {
        let armed = std::cell::Cell::new(None);
        let (i0, hour) = (std::time::Instant::now(), 3_600_000.);
        let first = dot_wake(&armed, Some(hour), 0., i0).unwrap();
        // Set back half an hour at once: the old instant is earlier than the wall says, kept.
        let set_back = i0 + std::time::Duration::from_secs(60);
        assert_eq!(dot_wake(&armed, Some(hour), 60_000. - hour / 2., set_back), Some(first));
        // It comes (an hour on the monotonic clock), the wall half an hour short: armed again.
        let came = first + std::time::Duration::from_millis(5);
        assert_eq!(dot_wake(&armed, Some(hour), hour / 2. + 5., came), Some(came + std::time::Duration::from_secs_f64(1_799.995)));
    }

    /// D3: on another Computer nothing this window sends changes that Computer's «Per dopo».
    #[test]
    fn on_another_computer_the_flag_there_is_kept() {
        let mut raw = SidebarState::default();
        raw.view.later = true;
        let grouping = SidebarOp::SetView { view: cadrega_sidebar::ViewPatch { group_by: Some(SidebarGroupBy::Project), ..Default::default() } };
        // Here: as it is.
        assert_eq!(keeping(grouping.clone(), &raw, true), vec![grouping.clone()]);
        // There: the grouping keeps the flag as it is there, the reset gives it back.
        let kept = keeping(grouping, &raw, false);
        assert_eq!(kept, vec![SidebarOp::SetView { view: cadrega_sidebar::ViewPatch { group_by: Some(SidebarGroupBy::Project), later: Some(true), ..Default::default() } }]);
        let mut doc = raw.clone();
        for op in &kept {
            cadrega_sidebar::apply(&mut doc, op);
        }
        assert!(doc.view.later && doc.view.group_by == SidebarGroupBy::Project);
        let mut doc = raw.clone();
        for op in keeping(SidebarOp::ResetView, &raw, false) {
            cadrega_sidebar::apply(&mut doc, &op);
        }
        assert!(doc.view.later);
        // A filter, a pin: as they are.
        let filter = SidebarOp::SetView { view: cadrega_sidebar::ViewPatch { filter: Some(cadrega_core_client::SidebarFilter::Running), ..Default::default() } };
        assert_eq!(keeping(filter.clone(), &raw, false), vec![filter]);
        // The view read there is the grouping under the flag.
        assert!(!shown_view(Some(&raw), false).later && shown_view(Some(&raw), true).later);
    }

    /// D6: nothing saved at all → «Niente per dopo», filter or no filter; saved chats the filter
    /// leaves out → the filter's sentence.
    #[test]
    fn the_empty_view_says_nothing_saved_only_with_nothing_saved() {
        assert!(says_empty(0));
        assert!(!says_empty(3));
    }

    /// D7: a preset whose time passed while the menu stayed open says so.
    #[test]
    fn a_preset_whose_time_passed_says_so() {
        let now = 1_764_590_400_000.;
        let shown = later_presets(now);
        let at = shown.iter().find(|p| p.id.starts_with("at:")).expect("a preset at a time");
        assert!(matches!(preset_pressed(&shown, &at.id, "c", now), Ok(SidebarOp::RemindChat { until: Some(u), .. }) if u == at.until));
        assert_eq!(preset_pressed(&shown, &at.id, "c", at.until + 1.), Err(PASSED));
    }

    /// The third button's drawing and its width read the same parts: «Later» without count by
    /// default, and bookmark + count when space is tight (`compact`).
    #[test]
    fn the_switchs_parts_are_the_label_or_compact_bookmark_number_and_dot() {
        let count = |saved, due| LaterCount { saved, due, next: None };
        // Default: «Later» word alone (no count), amber dot only when a reminder has come.
        assert_eq!(switch_parts(count(0, 0), false), [(SwitchPart::Label, 0.)]);
        assert_eq!(switch_parts(count(8, 0), false), [(SwitchPart::Label, 0.)]);
        assert_eq!(switch_parts(count(8, 2), false), [(SwitchPart::Label, 0.), (SwitchPart::Dot, lm::DOT_GAP)]);
        // Compact: bookmark + count (when > 0) + amber dot (when due > 0).
        assert_eq!(switch_parts(count(0, 0), true), [(SwitchPart::Bookmark, 0.)]);
        assert_eq!(switch_parts(count(8, 0), true), [(SwitchPart::Bookmark, 0.), (SwitchPart::Number(8), em::GAP_IN)]);
        assert_eq!(switch_parts(count(8, 2), true), [(SwitchPart::Bookmark, 0.), (SwitchPart::Number(8), em::GAP_IN), (SwitchPart::Dot, lm::DOT_GAP)]);
    }

    #[test]
    fn header_fits_tabs_and_tools_at_every_sidebar_width() {
        for titles in [true, false] {
            for projects in [true, false] {
                for offered in [true, false] {
                    for count in [0., 12., 44., 100.] {
                        for width in 210..=460 {
                            let available = width as f32 - 2. * super::super::style::metrics::SIDE;
                            let h = fit_header(available, titles, projects, offered, |font, compact, tight| {
                                let last = if !compact { 70. } else if tight { 17. } else { 17. + count };
                                [61. * font / 15., 55. * font / 15., last]
                            });
                            let right = INSET + h.tabs.iter().sum::<f32>() + h.gap * if offered { 2. } else { 1. };
                            let tools = 1 + usize::from(projects) + usize::from(h.filter);
                            let left = available - h.tool * tools as f32 - TOOL_GAP * (tools - 1) as f32;
                            assert!(left >= right + ROW_GAP - 0.01, "collision at {width}");
                            assert!(!h.filter || (available >= 380. && !h.compact));
                            if width == 320 { assert!(!h.filter && !h.compact); }
                            if width == 460 { assert!(h.filter && !h.compact); }
                            if width == 210 && projects && offered { assert!(!h.filter && h.compact); }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn organize_only_fits_with_all_three_words_in_a_wide_header() {
        let fit = |w, last| fit_header(w, true, true, true, |_, compact, _| [61., 55., if compact { 17. } else { last }]);
        assert!(!fit(379.9, 70.).filter);
        assert!(fit(380., 70.).filter);
        let wide_face = fit(380., 150.);
        assert!(!wide_face.filter && !wide_face.compact);
        let compact = fit(380., 250.);
        assert!(!compact.filter && compact.compact);
        assert_eq!(fit(290., 70.).tool, 28.);
    }

    #[test]
    fn the_stops_rank_left_to_right_and_a_state_is_shown_as_asked() {
        let at = |group_by, later| Shown { group_by, later };
        assert!(at(SidebarGroupBy::Project, false).rank() < at(SidebarGroupBy::Status, false).rank());
        assert!(at(SidebarGroupBy::Status, false).rank() < at(SidebarGroupBy::Project, true).rank());
        assert!(at(SidebarGroupBy::Status, true).rank() < at(SidebarGroupBy::Date, false).rank());
        let shown = at(SidebarGroupBy::Status, true).applied(&SidebarState::default());
        assert!(shown.view.later && shown.view.group_by == SidebarGroupBy::Status);
        assert!(by_project(&SidebarView::default()) && !by_project(&shown.view));
        // «Organizza chat» checks no grouping while «Per dopo» is shown.
        assert!(grouping_shown(&SidebarView { group_by: SidebarGroupBy::Status, ..SidebarView::default() }, SidebarGroupBy::Status));
        assert!(!grouping_shown(&shown.view, SidebarGroupBy::Status));
        assert!(is_group("later:due") && is_group("later:coming") && !is_group("status:done"));
    }

    #[test]
    fn a_window_on_another_computer_offers_no_third_stop() {
        let view = |group_by, later| SidebarView { group_by, later, ..SidebarView::default() };
        assert_eq!(stops(true), [SidebarStop::Projects, SidebarStop::Activity, SidebarStop::Later]);
        assert_eq!(stops(false), [SidebarStop::Projects, SidebarStop::Activity]);
        // Two fingers from Activity to the right: «Per dopo» here, an end there.
        assert_eq!(step(&view(SidebarGroupBy::Status, false), 1, true), Some(SidebarStop::Later));
        assert_eq!(step(&view(SidebarGroupBy::Status, false), 1, false), None);
        assert_eq!(step(&view(SidebarGroupBy::Status, false), -1, false), Some(SidebarStop::Projects));
        // The flag another window set is shown as the grouping under it.
        let state = SidebarState { view: view(SidebarGroupBy::Status, true), ..SidebarState::default() };
        assert!(shown(&state, true).view.later);
        assert!(!shown(&state, false).view.later && shown(&state, false).view.group_by == SidebarGroupBy::Status);
    }
}
