//! `cadrega-shell --timeline-proto --worklog-view <chat.json> [--view compact|reasoning|detailed]
//! [--width 760] [--theme dark|light] [--tint] [--check] [--shot out.png [seconds]]`
//!
//! A chat of the corpus (scripts/shell/timeline-worklog/corpus-chats.mjs) in a window of the
//! column's width, its work rows native and its messages the prototype's, one under the
//! other: to be read, scrolled, hovered, opened and closed, selected and copied by hand (what
//! would go to the clipboard, or to the Subagenti panel, a link, a fork, is printed). Its
//! clock runs from the corpus's moment, so the running turns run.
//!
//! `--shot` takes the window's own picture after a while (3 seconds unless said) and quits:
//! the staged scenes of docs/orchestra.md's notices are pictured so (scripts/shell/avvisi.mjs).
//! Its window, like a shielded one's (`CADREGA_SHELL_SHIELD`), takes neither the focus nor the
//! pointer, and the app does not come in front.
//!
//! `--tint`: the sub-agents' marks in their account's shades, as with Settings › Providers'
//! switch on (worklog/tint.rs), from the file's `providers` (the appearance's), `catalog`
//! (`models.list`'s) and `accounts` (each chat's provider and account, by chat), all optional.
//!
//! `--check` does it by script instead and prints what happened: every disclosure of the chat
//! pressed and its row's height read over the 180 ms the page eases it, what the pointer
//! reveals, a scroller turned, a selection across rows copied, what each kind of press asks,
//! and what laying the rows out costs. No picture: it works with the screen locked.
use super::corpus::{Chat, read_chat, view_of};
use super::look::WorkLook;
use super::out::{HitKind, Out, Vis};
use super::paint::{Hover, Moment};
use super::rows::{Data, RowState, Settings};
use super::{Action, hit_at, lay_out, press};
use crate::kit::Mode;
use crate::kit::style::StyleDoc;
use crate::kit::theme::Appearance;
use crate::timeline::select::{self, Pos, Selection};
use crate::timeline::shaper::GpuiShaper;
use crate::timeline::style::row_width;
use crate::timeline::view::{Placed, selection_color};
use cadrega_core_client::{Item, TurnStatus};
use cadrega_transcript::disclosure::{Disclosures, RowPlace, row_places};
use cadrega_transcript::{TranscriptRow, transcript_rows};
use gpui::{
    App, AppContext, Bounds, Context, CursorStyle, FocusHandle, Focusable, HitboxBehavior, InteractiveElement, IntoElement, KeyDownEvent, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, ParentElement, Pixels, Point, Render,
    ScrollWheelEvent, Styled, Window, WindowBounds, WindowOptions, canvas, div, point, px, size,
};
use std::collections::HashMap;
use std::time::Instant;

pub struct Options {
    file: String,
    view: String,
    width: f32,
    mode: Mode,
    check: bool,
    tint: bool,
    /// The window's picture, and after how many seconds.
    shot: Option<(String, f64)>,
    /// `--open card:<id>,…`: disclosures open from the start (a card extended in a picture).
    open: Vec<String>,
    /// `--style flat|fume` (Fumé unless said).
    style: String,
    /// `--height`: the window's (1000 unless said); `--scroll`: how far down it opens.
    height: f32,
    scroll: f32,
}

impl Options {
    pub fn parse(args: &[String]) -> Option<Options> {
        let i = args.iter().position(|a| a == "--worklog-view")?;
        let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
        Some(Options {
            file: args.get(i + 1).cloned().unwrap_or_default(),
            view: value("--view").unwrap_or_else(|| "reasoning".into()),
            width: value("--width").and_then(|w| w.parse().ok()).unwrap_or(760.),
            mode: if value("--theme").as_deref() == Some("light") { Mode::Light } else { Mode::Dark },
            check: args.iter().any(|a| a == "--check"),
            tint: args.iter().any(|a| a == "--tint"),
            open: value("--open").map(|v| v.split(',').filter(|k| !k.is_empty()).map(str::to_string).collect()).unwrap_or_default(),
            style: value("--style").unwrap_or_else(|| "fume".into()),
            height: value("--height").and_then(|h| h.parse().ok()).unwrap_or(1000.),
            scroll: value("--scroll").and_then(|h| h.parse().ok()).unwrap_or(0.),
            shot: args.iter().position(|a| a == "--shot").and_then(|i| {
                let path = args.get(i + 1)?.clone();
                let after = args.get(i + 2).and_then(|s| s.parse().ok()).unwrap_or(3.);
                Some((path, after))
            }),
        })
    }
}

/// The timeline's top padding, and the room a person's message takes under its bubble (its
/// actions, the list's): only the window's rhythm, not the rows'.
const TOP: f32 = 26.;
const USER_TOP: f32 = 12.;
const USER_BELOW: f32 = 48.;

enum Row {
    Work(Out),
    User(Placed),
}

pub struct ChatView {
    id: String,
    chat: Chat,
    /// `--tint`: the shades, and each chat's account.
    tints: Option<super::tint::AgentTints>,
    accounts: crate::timeline::native::Accounts,
    rows: Vec<TranscriptRow>,
    places: Vec<Option<RowPlace>>,
    states: HashMap<String, RowState>,
    disclosures: Disclosures,
    look: WorkLook,
    settings: Settings,
    shaper: GpuiShaper,
    width: f32,
    laid: Vec<(Row, f32)>,
    /// The rows' text for the prototype's selection: a work row's as its Laid.
    placed: Vec<Placed>,
    scroll: f32,
    /// Whose the wheel's gesture is: a row's scroller, or the window's scroll.
    latch: crate::timeline::list::Latch,
    viewport: Bounds<Pixels>,
    /// The row and hit under the pointer, and the hover before it with when it changed.
    hover: Option<(usize, Option<usize>)>,
    was: Option<(usize, Option<usize>)>,
    hover_since: f64,
    selection: Selection,
    dragging: bool,
    /// The row and hit with the keyboard (Tab and ⇧Tab move it, Return and Space press).
    keyboard: Option<(usize, usize)>,
    focus: FocusHandle,
    clock: Instant,
    /// The chat's moment at the clock's start.
    start: f64,
    /// A fixed moment (the check's), else the clock's.
    fixed: Option<f64>,
}

impl ChatView {
    fn now(&self) -> f64 {
        self.fixed.unwrap_or_else(|| self.start + self.clock.elapsed().as_secs_f64() * 1000.)
    }

    /// Lays every row out at the view's moment, one under the other.
    fn lay(&mut self) -> bool {
        let now = self.now();
        let (tints, accounts, own) = (&self.tints, &self.accounts, self.id.as_str());
        let tint_of = |chat: Option<&str>, provider: &str| {
            let account = accounts.get(chat.unwrap_or(own));
            tints.as_ref()?.tones_for(account.map(|(p, i)| (p.as_str(), i.as_deref())), provider)
        };
        let tint: Option<&dyn Fn(Option<&str>, &str) -> Option<std::sync::Arc<super::tint::Tones>>> = self.tints.is_some().then_some(&tint_of);
        let data = Data { items: &self.chat.items, turns: &self.chat.turns, executions: &self.chat.executions, summaries: &self.chat.summaries, extra: &self.chat.extra, tint, latest: Some(&self.chat.latest) };
        let width = row_width(self.width);
        let mut y = TOP;
        let mut laid = Vec::with_capacity(self.rows.len());
        let mut placed = Vec::with_capacity(self.rows.len());
        let mut animating = false;
        for (i, row) in self.rows.iter().enumerate() {
            let question = matches!(row, TranscriptRow::User { id } if self.chat.items.get(id).is_some_and(|it| it.questionnaire.is_some()));
            let x = (self.width - width) / 2.;
            if matches!(row, TranscriptRow::Work(_) | TranscriptRow::Messages(_)) || question {
                let state = self.states.entry(row.id().to_owned()).or_default();
                let out = lay_out(row, self.places[i], &data, self.settings, &self.look, &mut self.disclosures, state, &mut self.shaper, width, now);
                animating |= out.animating || out.ambient.is_some() || out.paint_beat.is_some();
                placed.push(Placed { laid: std::sync::Arc::new(super::as_laid(&out)), user: false, x, y });
                let h = out.height;
                laid.push((Row::Work(out), y));
                y += h;
            } else {
                let TranscriptRow::User { id } = row else { continue };
                let text = self.chat.items.get(id).map(|i| i.text.clone()).unwrap_or_default();
                let bubble = crate::timeline::layout::user(&mut self.shaper, &self.look.md, &text, width);
                let h = bubble.height;
                let p = Placed { laid: std::sync::Arc::new(bubble), user: true, x, y: y + USER_TOP };
                placed.push(Placed { laid: p.laid.clone(), user: true, x, y: y + USER_TOP });
                laid.push((Row::User(p), y));
                y += USER_TOP + h + USER_BELOW;
            }
        }
        self.laid = laid;
        self.placed = placed;
        animating
    }

    fn content_height(&self) -> f32 {
        self.laid.last().map_or(0., |(r, y)| y + match r {
            Row::Work(o) => o.height,
            Row::User(p) => USER_TOP + p.laid.height + USER_BELOW,
        })
    }

    fn to_content(&self, p: Point<Pixels>) -> (f32, f32) {
        (f32::from(p.x - self.viewport.origin.x), f32::from(p.y - self.viewport.origin.y) + self.scroll)
    }

    /// The row under a point, and its hit.
    fn hit(&self, x: f32, y: f32) -> Option<(usize, Option<usize>)> {
        let x0 = (self.width - row_width(self.width)) / 2.;
        for (i, (row, ry)) in self.laid.iter().enumerate() {
            let Row::Work(out) = row else { continue };
            if y >= *ry && y < ry + out.height {
                return Some((i, hit_at(out, x - x0, y - ry)));
            }
        }
        None
    }

    fn set_hover(&mut self, hover: Option<(usize, Option<usize>)>) {
        if hover != self.hover {
            self.was = self.hover;
            self.hover = hover;
            self.hover_since = self.now();
        }
    }

    /// A press on row `i`'s hit `h`: what it asks, printed; the row laid out again.
    fn press(&mut self, i: usize, h: usize) -> Option<Action> {
        let Row::Work(out) = &self.laid[i].0 else { return None };
        let id = self.rows[i].id().to_owned();
        let state = self.states.entry(id).or_default();
        let action = press(out, h, &mut self.disclosures, state);
        match &action {
            Some(Action::Relayout) | None => {}
            Some(other) => eprintln!("worklog: {other:?}"),
        }
        self.lay();
        action
    }

    fn mouse_down(&mut self, e: &MouseDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let (x, y) = self.to_content(e.position);
        // A press is no keyboard focus (`:focus-visible` is the keyboard's).
        self.keyboard = None;
        if let Some((i, Some(h))) = self.hit(x, y) {
            self.press(i, h);
        } else if let Some((i, None)) = self.hit(x, y)
            && let Row::Work(out) = &self.laid[i].0
            && let Some(link) = super::link_at(out, x - (self.width - row_width(self.width)) / 2., y - self.laid[i].1)
        {
            eprintln!("worklog: link {link:?}");
        } else if let Some(pos) = select::hit(&self.placed, x, y) {
            self.selection.anchor = Some(pos);
            self.selection.head = Some(pos);
            self.dragging = true;
        }
        cx.notify();
    }

    fn mouse_move(&mut self, e: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        let (x, y) = self.to_content(e.position);
        let hover = self.hit(x, y);
        self.set_hover(hover);
        if self.dragging
            && let Some(pos) = select::hit(&self.placed, x, y)
        {
            self.selection.head = Some(pos);
        }
        cx.notify();
    }

    fn mouse_up(&mut self, _: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        self.dragging = false;
        cx.notify();
    }

    fn wheel(&mut self, e: &ScrollWheelEvent, window: &mut Window, cx: &mut Context<Self>) {
        let dy = -f32::from(e.delta.pixel_delta(window.line_height()).y);
        let (x, y) = self.to_content(e.position);
        // A scroller inside a row takes the wheel first, as the page's nested scrolling does: the
        // innermost under it that can still go that way, and whoever takes a gesture's first
        // move keeps the gesture (`Latch`).
        let (now, mut latch) = (self.now(), self.latch);
        let row = latch.row(e.touch_phase, dy, now, || {
            let Some((i, _)) = self.hit(x, y) else { return false };
            let (Row::Work(out), top) = (&self.laid[i].0, self.laid[i].1) else { return false };
            let id = self.rows[i].id().to_owned();
            super::wheel_at(out, x - (self.width - row_width(self.width)) / 2., y - top, dy, self.states.entry(id).or_default())
        });
        self.latch = latch;
        if row {
            self.lay();
            cx.notify();
            return;
        }
        let max = (self.content_height() - f32::from(self.viewport.size.height)).max(0.);
        self.scroll = (self.scroll + dy).clamp(0., max);
        cx.notify();
    }

    /// The next hit Tab reaches, through the rows in order (⇧Tab backwards).
    fn tab(&mut self, back: bool) {
        let mut all: Vec<(usize, usize)> = Vec::new();
        for (i, (row, _)) in self.laid.iter().enumerate() {
            if let Row::Work(out) = row {
                all.extend(out.focus_order().into_iter().map(|h| (i, h)));
            }
        }
        if all.is_empty() {
            return;
        }
        let at = self.keyboard.and_then(|k| all.iter().position(|a| *a == k));
        let next = match (at, back) {
            (None, false) => 0,
            (None, true) => all.len() - 1,
            (Some(i), false) => (i + 1) % all.len(),
            (Some(i), true) => (i + all.len() - 1) % all.len(),
        };
        self.keyboard = Some(all[next]);
    }

    fn key_down(&mut self, e: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let k = &e.keystroke;
        if k.key == "tab" {
            self.tab(k.modifiers.shift);
        } else if (k.key == "enter" || k.key == "space") && self.keyboard.is_some() {
            let (i, h) = self.keyboard.unwrap();
            let key = match &self.laid[i].0 {
                Row::Work(o) => o.hits.get(h).map(|x| format!("{:?}", x.kind)),
                _ => None,
            };
            self.press(i, h);
            // The same button keeps the keyboard after the row is laid out again.
            if let (Row::Work(o), Some(key)) = (&self.laid[i].0, key) {
                let same = o.hits.iter().position(|x| format!("{:?}", x.kind).split(" open").next() == key.split(" open").next());
                self.keyboard = same.map(|h| (i, h));
            }
        } else if k.key == "escape" {
            self.keyboard = None;
        } else if k.modifiers.platform && k.key == "c" {
            // Never the clipboard: what a copy would hold, printed.
            eprintln!("worklog: copy {:?}", select::copied(&self.placed, &self.selection));
        } else if k.modifiers.platform && k.key == "a" {
            self.selection.anchor = Some(select::start_of(&self.placed));
            self.selection.head = Some(select::end_of(&self.placed));
        }
        cx.notify();
    }
}

impl Focusable for ChatView {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for ChatView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let animating = self.lay();
        let entity = cx.entity();
        let paint_entity = entity.clone();
        let fading = self.now() - self.hover_since < 120.;
        if animating || fading {
            window.request_animation_frame();
        }
        div()
            .size_full()
            .bg(self.look.md.background)
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::key_down))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::mouse_down))
            .on_mouse_move(cx.listener(Self::mouse_move))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::mouse_up))
            .on_scroll_wheel(cx.listener(Self::wheel))
            .child(
                canvas(
                    move |bounds, window, cx| {
                        let hitbox = window.insert_hitbox(bounds, HitboxBehavior::Normal);
                        entity.update(cx, |this, _| this.viewport = bounds);
                        hitbox
                    },
                    move |bounds, hitbox, window, cx| {
                        paint_entity.update(cx, |this, cx| {
                            let hand = this.hover.and_then(|(i, h)| Some((i, h?))).is_some_and(|(i, h)| matches!(&this.laid[i].0, Row::Work(o) if o.hits[h].hand));
                            window.set_cursor_style(if hand { CursorStyle::PointingHand } else { CursorStyle::IBeam }, &hitbox);
                            let origin = bounds.origin - point(px(0.), px(this.scroll));
                            let highlight = selection_color(window.is_window_active());
                            let now = this.now();
                            let age = now - this.hover_since;
                            let x0 = (this.width - row_width(this.width)) / 2.;
                            window.with_content_mask(Some(gpui::ContentMask { bounds }), |window| {
                                for (i, (row, y)) in this.laid.iter().enumerate() {
                                    match row {
                                        Row::Work(out) => {
                                            let selection = &this.selection;
                                            let selected = |t: usize, len: usize| selection.range_in(Pos { row: i, text: t, at: 0 }, len);
                                            let on = this.hover.filter(|h| h.0 == i);
                                            let was = this.was.filter(|h| h.0 == i);
                                            let born = this.states.get(this.rows[i].id()).and_then(|s| s.born).unwrap_or(now);
                                            let m = Moment {
                                                origin: origin + point(px(x0), px(*y)),
                                                hover: on.and_then(|h| h.1),
                                                row_hover: on.is_some(),
                                                was: Hover { hit: was.and_then(|h| h.1), row: was.is_some(), hit_age: age, row_age: if on.is_some() != was.is_some() { age } else { f64::INFINITY } },
                                                focus: this.keyboard.filter(|f| f.0 == i).map(|f| f.1),
                                                held: None,
                                                t: now - born,
                                                marks_t: now - born,
                                                frozen: false,
                                                selected: &selected,
                                                highlight,
                                                found: None,
                                            };
                                            super::paint::paint(out, &this.look, &m, window, cx);
                                        }
                                        Row::User(p) => {
                                            let at = origin + point(px(p.x), px(p.y));
                                            crate::timeline::view::paint_decos(&p.laid.decos, at, &this.look.md, window);
                                            for (k, t) in p.laid.texts.iter().enumerate() {
                                                let range = this.selection.range_in(Pos { row: i, text: k, at: 0 }, t.para.text.len());
                                                crate::timeline::view::paint_text(t, at, range, highlight, window);
                                            }
                                        }
                                    }
                                }
                            });
                        });
                    },
                )
                .size_full(),
            )
    }
}

/// The check: everything the pointer and the clock do to the rows, by script.
fn check(view: &mut ChatView) {
    let t0 = view.chat.now;
    view.fixed = Some(t0);
    let started = Instant::now();
    view.lay();
    let first = started.elapsed().as_secs_f64() * 1000.;
    let started = Instant::now();
    for _ in 0..10 {
        view.lay();
    }
    let again = started.elapsed().as_secs_f64() * 100.;
    println!("layout: {} rows, {:.1} ms the first time, {:.2} ms each time after", view.rows.len(), first, again);
    // `--layout-only` (a measure of the rows' cost, carte/guscio §4): nothing more.
    if std::env::args().any(|a| a == "--layout-only") {
        return;
    }
    // Every disclosure, pressed and eased.
    let mut pressed = 0;
    for i in 0..view.laid.len() {
        let Row::Work(out) = &view.laid[i].0 else { continue };
        let toggles: Vec<(usize, String, bool)> = out.hits.iter().enumerate().filter_map(|(h, hit)| match &hit.kind {
            HitKind::Toggle { key, open, .. } => Some((h, key.clone(), *open)),
            _ => None,
        }).collect();
        for (_, key, open) in toggles.into_iter().take(3) {
            let height = |v: &ChatView| match &v.laid[i].0 {
                Row::Work(o) => o.height,
                _ => 0.,
            };
            // The hit's index may move as rows change: find it again by key.
            let Some(h) = (match &view.laid[i].0 {
                Row::Work(o) => o.hits.iter().position(|x| matches!(&x.kind, HitKind::Toggle { key: k, .. } if *k == key)),
                _ => None,
            }) else {
                // Folded away by an earlier press.
                continue;
            };
            let open = match &view.laid[i].0 {
                Row::Work(o) => matches!(&o.hits[h].kind, HitKind::Toggle { open: true, .. }),
                _ => open,
            };
            let before = height(view);
            view.fixed = Some(t0 + 1000. * pressed as f64);
            let at = view.now();
            view.press(i, h);
            let mut seen = vec![format!("{before:.1}")];
            for dt in [0., 45., 90., 135., 180., 240.] {
                view.fixed = Some(at + dt);
                view.lay();
                seen.push(format!("{:.1}", height(view)));
            }
            println!("row {i} {} {key}: {} → heights {}", if open { "closes" } else { "opens" }, if seen.last() != seen.first() { "eased" } else { "same" }, seen.join(" "));
            pressed += 1;
        }
    }
    view.fixed = Some(t0 + 1000. * pressed as f64 + 1000.);
    view.lay();
    // What the pointer reveals: the hidden chevrons and actions, their ops' visibility.
    let mut hover_ops = 0;
    let mut row_ops = 0;
    for (row, _) in &view.laid {
        if let Row::Work(out) = row {
            hover_ops += out.ops.iter().filter(|o| matches!(o.vis, Vis::Hover(_))).count();
            row_ops += out.ops.iter().filter(|o| o.vis == Vis::RowHover).count();
        }
    }
    println!("pointer: {hover_ops} pieces shown under their line's pointer (chevrons, grounds), {row_ops} under the row's (a turn's actions), each laid out either way");
    // The diff card: its page tipping as the pointer comes onto a row of it (0, 45, 90, 180 ms).
    for i in 0..view.laid.len() {
        let Row::Work(out) = &view.laid[i].0 else { continue };
        let Some((tilt, r)) = out.ops.iter().find_map(|op| match &op.paint {
            super::out::Paint::Picture { tilt: Some(t), rect, .. } => Some((t.clone(), *rect)),
            _ => None,
        }) else {
            continue;
        };
        let row_hit = tilt.hits.clone().find(|&h| matches!(&out.hits[h].kind, HitKind::Review { path: Some(_), .. }));
        let none = |_: usize, _: usize| None;
        let seen: Vec<String> = [0., 45., 90., 180.]
            .iter()
            .map(|&age| {
                let m = super::paint::Moment { origin: gpui::point(px(0.), px(0.)), hover: row_hit, row_hover: true, was: super::paint::Hover { hit: None, row: true, hit_age: age, row_age: f64::INFINITY }, focus: None, held: None, t: 0., marks_t: 0., frozen: true, selected: &none, highlight: gpui::transparent_black(), found: None };
                let p = super::paint::tilted(&tilt, &m);
                let b = tilt.bounds(r, p);
                format!("{p:.2} ({:.1}×{:.1})", b.w, b.h)
            })
            .collect();
        println!("diff card, row {i}: the page tips as the pointer comes on a file: {}", seen.join(", "));
    }
    // Each kind of press other than a disclosure.
    for i in 0..view.laid.len() {
        let Row::Work(out) = &view.laid[i].0 else { continue };
        let kinds: Vec<(usize, String)> = out.hits.iter().enumerate().filter(|(_, h)| !matches!(h.kind, HitKind::Toggle { .. } | HitKind::Scroll(_))).map(|(k, h)| (k, format!("{:?}", h.kind))).collect();
        let mut seen = std::collections::HashSet::new();
        for (_, kind) in kinds.into_iter().filter(|(_, k)| seen.insert(k.split(['(', '{']).next().unwrap_or("").to_string() + if k.contains("path: None") { "-" } else { "" })) {
            // A press before may have laid the row out again: the hit by what it does.
            let Some(h) = (match &view.laid[i].0 {
                Row::Work(o) => o.hits.iter().position(|x| format!("{:?}", x.kind) == kind),
                _ => None,
            }) else {
                continue;
            };
            let a = view.press(i, h);
            println!("press row {i}: {} → {a:?}", kind.chars().take(60).collect::<String>());
        }
    }
    // The live row's numbers a second later: what rolls, and how far along it is.
    if view.chat.turns.values().any(|t| t.status == TurnStatus::Running) {
        let t1 = view.now() + 1000.;
        view.fixed = Some(t1);
        view.lay();
        for dt in [0., 110., 275., 550., 720.] {
            view.fixed = Some(t1 + dt);
            view.lay();
            let mut said = Vec::new();
            for (id, state) in &mut view.states {
                for (key, shown) in state.rolling(t1 + dt) {
                    let moving: Vec<String> = shown.iter().filter(|c| c.alpha < 1. || c.dy != 0. || c.scale != 1.).map(|c| format!("{:?} α{:.2} dy{:+.1} ×{:.2}", c.text, c.alpha, c.dy, c.scale)).collect();
                    said.push(format!("{key}: {}", moving.join(", ")));
                }
                let _ = id;
            }
            said.sort();
            println!("roll +{dt:>3} ms: {}", if said.is_empty() { "settled".to_string() } else { said.join(" | ") });
        }
    }
    // A selection from the first row's start to the end of the third: what a copy holds.
    if view.placed.len() >= 3 {
        view.selection.anchor = Some(Pos { row: 0, text: 0, at: 0 });
        let last = &view.placed[2].laid.texts;
        view.selection.head = Some(Pos { row: 2, text: last.len().saturating_sub(1), at: last.last().map_or(0, |t| t.para.text.len()) });
        let text = select::copied(&view.placed, &view.selection);
        println!("copy of rows 0–2: {} characters: {:?}…", text.chars().count(), text.chars().take(160).collect::<String>());
    }
    let _ = TurnStatus::Running;
}

pub fn run(options: Options) {
    let Some((id, chat)) = read_chat(std::path::Path::new(&options.file)) else {
        return eprintln!("--worklog-view: {} does not read", options.file);
    };
    let (tints, accounts) = if options.tint {
        let file: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&options.file).unwrap_or_default()).unwrap_or_default();
        let mut prefs: cadrega_core_client::ProviderOrder = serde_json::from_value(file["providers"].clone()).unwrap_or_default();
        prefs.subagent_tint = true;
        let catalog: Option<cadrega_core_client::ModelCatalog> = serde_json::from_value(file["catalog"].clone()).ok();
        let accounts = file["accounts"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(chat, a)| Some((chat.clone(), (a["provider"].as_str()?.to_string(), a["providerInstanceId"].as_str().map(str::to_string)))))
            .collect();
        (Some(super::tint::AgentTints::new(catalog.as_ref(), &prefs)), accounts)
    } else {
        (None, HashMap::new())
    };
    // A picture's window, or a shielded one's, is neither the focus nor in the way (main.rs
    // `takes_focus`).
    let quiet = options.shot.is_some() || crate::shield::enabled();
    unsafe {
        std::env::set_var("TZ", "Europe/Rome");
    }
    let look_dir = std::path::Path::new("scripts/shell/timeline-corpus/look");
    let appearance: Option<Appearance> = serde_json::from_str(&std::fs::read_to_string(look_dir.join("appearance.json")).unwrap_or_default()).ok();
    let style = StyleDoc::certified_one(&options.style).unwrap_or_else(|| StyleDoc::flat().clone());
    let open = options.open.clone();
    gpui::FONT_SMOOTHING.store(false, std::sync::atomic::Ordering::Relaxed);
    let view_kind = view_of(&options.view);
    crate::shield::application().run(move |cx: &mut App| {
        crate::kit::init(cx);
        crate::timeline::fonts::register(cx);
        let bounds = Bounds::centered(None, size(px(options.width), px(options.height)), cx);
        let check_mode = options.check;
        let window = cx
            .open_window(WindowOptions { window_bounds: Some(WindowBounds::Windowed(bounds)), focus: !check_mode && !quiet, ..Default::default() }, |window, cx| {
                let mut shaper = GpuiShaper::new(window.text_system().clone());
                shaper.scale = window.scale_factor();
                let items: Vec<&Item> = {
                    let mut v: Vec<&Item> = chat.order.iter().filter_map(|id| chat.items.get(id)).collect();
                    v.sort_by_key(|i| i.order);
                    v
                };
                let rows = transcript_rows(&items, &chat.turns.iter().map(|(k, v)| (k.clone(), v.clone())).collect(), chat.now);
                let live = chat.turns.values().any(|t| t.status == TurnStatus::Running);
                let running = chat.turns.values().find(|t| t.status == TurnStatus::Running).map(|t| t.run_id.clone());
                let places = row_places(&rows, &HashMap::new(), live, running.as_deref());
                let look = WorkLook::new(options.mode, &style, appearance.as_ref(), false);
                let start = chat.now;
                cx.new(|cx| {
                    let mut view = ChatView {
                        id,
                        chat,
                        tints,
                        accounts,
                        rows,
                        places,
                        states: HashMap::new(),
                        disclosures: {
                            let mut d = Disclosures::default();
                            for key in &open {
                                d.toggle(key, &[], false);
                            }
                            d
                        },
                        look,
                        settings: Settings { view: view_kind, serves: Default::default(), viewport: 1000., reduced_motion: false, frozen: false, activity_at: None, plan_docked: false },
                        shaper,
                        width: options.width,
                        laid: Vec::new(),
                        placed: Vec::new(),
                        scroll: options.scroll,
                        latch: Default::default(),
                        viewport: Bounds::default(),
                        hover: None,
                        was: None,
                        hover_since: 0.,
                        selection: Selection::default(),
                        dragging: false,
                        keyboard: None,
                        focus: cx.focus_handle(),
                        clock: Instant::now(),
                        start,
                        fixed: None,
                    };
                    if check_mode {
                        check(&mut view);
                    }
                    view
                })
            })
            .expect("the work log's window opens");
        if check_mode {
            cx.quit();
            return;
        }
        if quiet {
            // The system's pointer goes through it; `CADREGA_SHELL_QUIET=<alpha>` as main.rs's.
            let _ = window.update(cx, |_, window, _| match std::env::var("CADREGA_SHELL_QUIET").ok().and_then(|a| a.parse::<f64>().ok()) {
                Some(alpha) => crate::timeline::listcheck::quiet(window, alpha),
                None => {
                    use objc::{msg_send, sel, sel_impl};
                    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                    if let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                        // SAFETY: the view is the window's own, alive while the window is.
                        unsafe {
                            let ns: cocoa::base::id = msg_send![h.ns_view.as_ptr() as cocoa::base::id, window];
                            let _: () = msg_send![ns, setIgnoresMouseEvents: cocoa::base::YES];
                        }
                    }
                }
            });
        } else {
            let _ = window.update(cx, |view, window, _| window.focus(&view.focus));
            cx.activate(true);
        }
        if let Some((path, after)) = options.shot.clone() {
            let _ = window.update(cx, |_, window, cx| {
                window
                    .spawn(cx, async move |cx| {
                        cx.background_executor().timer(std::time::Duration::from_secs_f64(after)).await;
                        let _ = cx.update(|window, cx| {
                            use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                            if let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                                eprintln!("shot {path}: {}", crate::shot::window(h.ns_view.as_ptr() as cocoa::base::id, &path));
                            }
                            cx.quit();
                        });
                    })
                    .detach();
            });
        }
    });
}
