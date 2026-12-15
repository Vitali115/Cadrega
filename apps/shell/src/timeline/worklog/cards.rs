//! Messages between chats as cards (contract «Carte dei messaggi tra chat», §3): a band of them
//! where `cadrega-transcript` puts a `messages` row, as the approved prototypes draw them
//! (`timeline-orchestra/fume/index5.html`, «Fumé · in rilievo», for the frame and the sheet;
//! `orchestra-cards-v7.html` for the head, the two targets and the arrival, its configuration
//! «Luce + scritte», «Provider a colori», the time shown).
//!
//! - **Closed**, a card is 162 px tall whatever it says (frame 1 + 7, the head's 22, 6, the
//!   118 px sheet, 7 + 1: v4's lower card): the list reserves a band from its count alone
//!   (`closed_height`). Its head is one line. A card with Orchestra's agents (no Bot or group
//!   among its peers) has v7's head 5, «freccia sul provider»: the chat's provider's mark (17 px,
//!   in its provider's colour, `marks::tint`), an arrow badge on its corner (13 px, `↗` sent,
//!   `↙` received), the chat's name (the part before « · » brighter), then the kind or the chat's
//!   state, the time and `i/n`; what does not leave the name 96 px goes in order (`Fit`): the
//!   counter, then the time; the band takes the furthest step any closed card needed. A Bot's
//!   card keeps its own head (the arrow, its face, «da …» / «a …»). Its sheet holds the title
//!   (three lines at most) and a glimpse of the first 700 characters of the rest, clipped and faded.
//! - **Two targets, no buttons** (v7): the whole head opens the chat (the peer beside this chat,
//!   ⌘ in front: `HitKind::CardHead`, as «Vai alla chat»); the sheet extends the card, and reduces
//!   it again (`HitKind::Card`). Under the pointer («Luce + scritte») the head lights, the name
//!   takes the title's ink and ends before «Apri la chat ↗» («Apri ↗» once the time went, or for
//!   a choice), which stands where the state was; the sheet lightens and a chevron shows at its
//!   foot, `⌄`, `⌃` when extended. The head opens the chats it names that this timeline has: one
//!   directly, several by a choice in the card's menu at the head; with none (gone, or another
//!   Computer's) it is no target, only where a sent card's tip shows. Keyboard: Return on the head
//!   opens; Return or Space on the sheet extends. Its menu (Vai alla chat or Vai a …, Estendi or
//!   Riduci, Copia il messaggio) opens on a right click, with ⌃Return or ⇧F10 on the head or the
//!   sheet, and from VoiceOver («show menu», and the menu's acts as custom actions).
//! - **The badge** sits in a hole cut out of the mark (`holed`): behind it is the card's own
//!   ground at that height, whatever the card's height, lit with the head.
//! - **Extended**, it takes a line of its own at `open_width`, against its side, and shows the
//!   whole message (13 on 19.5, v7's `.card.open .md`), 28 px under it for its chevron; the
//!   cards before and after it stay cards.
//! - A band wraps (`band_layout`): never a scroller of its own, which would fight the swipe
//!   between chats.
//! - **Motion.** Arrival (v7 `animateIn`, a message that has just come): it shows in 240 ms where
//!   it enters (faded in on `cubic-bezier(.2, .8, .2, 1)`), then slides 720 ms to its place on
//!   `cubic-bezier(.55, 0, .2, 1)`, 560 ms after the one before or later, once that one has left
//!   the spot it enters at. A sent card enters at the band's left, a received one at its right,
//!   and never across a card already shown: the app keeps a band's cards in their order (v7's
//!   sent band is reversed), so a sent card after another enters by it. Reduced motion: a 200 ms
//!   fade, all at once. Extend and reduce: 480 ms on `cubic-bezier(.32, .72, 0, 1)`; each card's box moves
//!   from where it was to where it goes, the band's height with it, and the rows below slide; the
//!   card that changes shape cross-fades its two pictures in 320 ms, each at its own size (the
//!   larger one uncovered as the box grows), above its neighbours. The hover's words and chevron
//!   come 5 px into place (`Vis::Nudge`; with reduced motion they only show). A card waiting its
//!   turn to come in takes no press, no pointer and no focus (`Out::inert_since`).
//! - **Cost.** A sheet's content is laid out once per item, shape, width and look and kept
//!   (`CardsState`); a frame of motion moves and clips what is kept. Painted, a tall card's
//!   surfaces keep their gradient tiles to their rounded ends (paint.rs `paint_surface`).
use super::out::*;
use super::rows::{Cx, bezier, chat_line, local_time};
use crate::timeline::layout::{Rect, Role, markdown_at};
use crate::timeline::markdown::parse;
use crate::timeline::style::Metrics;
use crate::timeline::text::Wrap;
use cadrega_core_client::Item;
use cadrega_transcript::{Direction, band_layout, card_dropped, card_kind, card_text_ref, is_fresh_card, message_essence, message_kind_label, open_width};
use gpui::Hsla;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// The band's own space above and below, as a message row's (`padding: 12px 16px 0`,
/// `margin-bottom: 22px`).
pub const TOP: f32 = 12.;
pub const BOTTOM: f32 = 22.;
const INSET: f32 = 16.;
const BORDER: f32 = 1.;
const PAD: f32 = 7.;
/// The head: v7's `.head`, 22 px, 12 px on 17, 5 px in on the left and 6 on the right.
const HEAD: f32 = 22.;
const HEAD_GAP: f32 = 6.;
const HEAD_LEFT: f32 = 5.;
const HEAD_RIGHT: f32 = 6.;
/// Between the head's parts (`.head { gap: 6px }`): the name, the kind, the counter.
const PART_GAP: f32 = 6.;
/// The sheet: v7's 118 px (v4: «leggermente un po' più bassa», 138 → 118).
pub const SHEET: f32 = 118.;
/// A closed card's height, from its geometry alone.
pub const CLOSED: f32 = BORDER + PAD + HEAD + HEAD_GAP + SHEET + PAD + BORDER;
const SHEET_RADIUS: f32 = 14.;
const LINE_GAP: f32 = 10.;
const FADE: f32 = 36.;
/// Under the pointer the glimpse's fade grows to 58 px, the sheet's colour from 58 % (v7
/// `.card:not(.open) .sheet:hover::after`).
const FADE_HOVER: f32 = 58.;
/// The provider's mark (`.badged`, `.ic`): a 17 px box, its 16 px glyph, 7 px before the name.
const ICON: f32 = 17.;
const ICON_GLYPH: f32 = 16.;
const ICON_GAP: f32 = 7.;
/// The arrow's badge on the mark's corner (`.badge`): 13 px round, 6 px past its right and 5 past
/// its bottom, on the card's own ground; its arrow 11 px, 2.7 thick.
const BADGE: f32 = 13.;
const BADGE_GLYPH: f32 = 11.;
const BADGE_PAST: (f32, f32) = (6., 5.);
/// The head's light under the pointer (`.head::before`): 3 px past it on each side, 4 above
/// and below, 13 px corners, the title's ink at 7 %.
const LIGHT_PAST: (f32, f32) = (3., 4.);
const LIGHT_RADIUS: f32 = 13.;
/// «Apri la chat ↗» (`.go-hint`): 12 px words at 550, a 12 px arrow 4 px after them, from 5 px
/// to the right.
const GO_ICON: f32 = 12.;
const GO_GAP: f32 = 4.;
/// The chevron at the sheet's foot under the pointer (`.ext-hint`): 15 px, 7 px from its end,
/// from 5 px below.
const CHEVRON: f32 = 15.;
const CHEVRON_FOOT: f32 = 7.;
/// Extended, the sheet keeps 28 px under the message for its chevron (`padding-bottom: 28px`).
const OPEN_FOOT: f32 = 28.;
/// A card this wide or less says «Apri ↗» on a Bot's head (v6's narrow card).
const NARROW: f32 = 236.;
/// The least of a chat's name a head shows before it gives anything else up (v7 `NAME_MIN`).
const NAME_MIN: f32 = 96.;
const MOVE_MS: f64 = 480.;
const MORPH_MS: f64 = 320.;
/// Arrival (v7 `animateIn`): shown where it enters, then slid to its place; one after another.
const APPEAR_MS: f64 = 240.;
const SLIDE_MS: f64 = 720.;
const STAGGER_MS: f64 = 560.;
/// Reduced motion: it fades in where it is.
const REDUCED_MS: f64 = 200.;
const GLIMPSE_CHARS: usize = 700;
/// v7's glyphs, in the stroke of its 24 grid: the way out to the chat, the chevrons, the badge's
/// arrows (thicker, to read on a narrow card).
const EXT: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="{color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M8.5 7H17v8.5"/></svg>"#;
const CHEVRON_DOWN: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="{color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6.5 9.5 5.5 5.5 5.5-5.5"/></svg>"#;
const CHEVRON_UP: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="{color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6.5 14.5 5.5-5.5 5.5 5.5"/></svg>"#;
const BADGE_SENT: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="{color}" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M9.5 7H17v7.5"/></svg>"#;
const BADGE_RECEIVED: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="{color}" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"><path d="M17 7 7 17M14.5 17H7V9.5"/></svg>"#;

/// The cards' own Markdown: the prototype's `.md`, a glimpse at 12.5 on 18 (every heading 13 on
/// 18, its margins 8 and 3; 7 between blocks; lists 16 in) and extended at v7's 13 on 19.5 (7
/// between blocks, lists 8 below and 18 in; headings 15, margins 16 and 6; tables 13 on 19, as
/// the page's). Code blocks at 11.5 on 1.5, inline code at v7's 11.5.
pub const GLIMPSE: Metrics = Metrics {
    headings: [(13., 18., 600, 8., 3.); 6],
    p_margin: 7.,
    list_pad: 16.,
    list_margin_top: 0.,
    list_margin_bottom: 7.,
    item_pad: 0.,
    item_margin: 1.,
    pre_code: (11.5, 17.25),
    pre_pad: (7., 9.),
    pre_margin: (0., 7.),
    code: (11.5, 18.),
    quote_margin: 7.,
    quote_pad_x: 10.,
    rule_margin: 6.,
    cell_pad: (3., 6.),
    cell_text: Some((11.5, 16.)),
};
pub const OPEN: Metrics = Metrics {
    headings: [(15., 18., 600, 16., 6.); 6],
    p_margin: 7.,
    list_pad: 18.,
    list_margin_top: 0.,
    list_margin_bottom: 8.,
    item_pad: 0.,
    item_margin: 1.,
    pre_code: (11.5, 17.25),
    pre_pad: (7., 9.),
    pre_margin: (0., 7.),
    code: (11.5, 19.5),
    quote_margin: 7.,
    quote_pad_x: 12.,
    rule_margin: 8.,
    cell_pad: (3., 6.),
    cell_text: Some((13., 19.)),
};
/// The extended message's text: v7's `.card.open .md { font-size: 13px; line-height: 19.5px }`.
const OPEN_TEXT: (f32, f32) = (13., 19.5);

/// `cubic-bezier(.32, .72, 0, 1)`.
fn curve(t: f32) -> f32 {
    bezier(0.32, 0.72, 0., 1., t)
}

/// What a band keeps between frames: where each card was drawn and how, a change of shape
/// under way, the sheets laid out, and what has come in.
#[derive(Clone, Debug, Default)]
pub struct CardsState {
    drawn: HashMap<String, (Rect, bool)>,
    height: Option<f32>,
    moving: Option<Moving>,
    sheets: HashMap<(String, bool), (u64, Arc<Sheet>)>,
    /// Each card's head laid out at its origin, kept while it says the same.
    heads: HashMap<String, (u64, Arc<Out>)>,
    /// What each Orchestra head's fit is measured from, kept while it says the same.
    widths: HashMap<String, (u64, Widths)>,
    seen: HashSet<String>,
    arrivals: HashMap<String, Arrival>,
}

impl CardsState {
    /// What its kept layouts hold, roughly (the chat's byte budget counts it).
    pub fn bytes(&self) -> usize {
        let out = |o: &Out| o.ops.len() * 96 + o.texts.iter().map(|t| t.para.text.len() * 3 + t.para.items.len() * 64 + 256).sum::<usize>();
        self.sheets.values().map(|(_, s)| out(&s.out)).sum::<usize>() + self.heads.values().map(|(_, h)| out(h)).sum::<usize>()
    }
}

/// A card coming in: when it starts (ms, the wall clock), how far from its place it shows
/// first (px along x), where that is in its band and on which line.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Arrival {
    at: f64,
    dx: f32,
    start: f32,
    line: usize,
}

#[derive(Clone, Debug)]
struct Moving {
    from: HashMap<String, (Rect, bool)>,
    from_height: f32,
    since: f64,
}

/// A sheet's content laid out at its origin (the sheet's top left): its texts and paint, its
/// height (a closed one's is the sheet's 118), and its title (what a reader hears of it).
#[derive(Clone, Debug)]
struct Sheet {
    out: Out,
    height: f32,
    title: String,
}

/// The height of a band of `n` cards, all closed, in a row `row_width` wide: no text is laid out.
pub fn closed_height(n: usize, row_width: f32) -> f32 {
    let lines = band_layout(f64::from(row_width - 2. * INSET), n).lines as f32;
    TOP + lines * CLOSED + (lines - 1.) * LINE_GAP + BOTTOM
}

/// A peer's face on the head.
enum Face {
    Bot { shape: String, color: String },
    Chat(String),
    Gone,
}

/// One card, read from its record.
struct Card<'b> {
    item: &'b Item,
    out: bool,
    /// «a …» / «da …» (a Bot's head), and the peer's name alone (an Orchestra head's chip).
    who: String,
    name: String,
    faces: Vec<Face>,
    /// An Orchestra card: no Bot or group among its peers (v6's head). Else a Bot's card, whose
    /// head stays as it was.
    orchestra: bool,
    /// The chat's provider's colour, as the sidebar tints its mark (`marks::tint`): v7's
    /// «Provider a colori», the mark alone wears it.
    tint: Hsla,
    /// After the name: the kind, or a sent card's chat state, and the time («Risposta · 03:43»);
    /// the same apart; the bytes of its state word that shimmer while the chat works.
    right: String,
    word: Option<String>,
    time: String,
    shimmer: Option<usize>,
    text: &'b str,
    /// The rest is not here (`card_text`'s `more`): a quiet last line says where (`line`).
    more: bool,
    line: Option<&'static str>,
    kind: Option<&'static str>,
    open: bool,
    /// The chats it names that this timeline has, with their names, in order (a chat gone, or
    /// another Computer's, is not among them): what its head opens, one or a choice of them.
    reach: Vec<(String, String)>,
    /// What a sent card's chat is doing, said by its tip (`doing`).
    doing: Option<String>,
}

fn message(item: &Item) -> Option<&Value> {
    item.rest.get("botMessage").filter(|m| !m.is_null())
}

/// A chat's name as the chats' list has it: a Bot's own, else its title.
fn name_of(chats: &HashMap<String, Value>, id: &str) -> Option<String> {
    let c = chats.get(id)?;
    c.get("bot").and_then(|b| b.get("name")).and_then(Value::as_str).filter(|n| !n.is_empty()).or_else(|| c.get("title").and_then(Value::as_str).filter(|n| !n.trim().is_empty())).map(str::to_string)
}

fn peers(m: &Value) -> Vec<String> {
    m.get("peers").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

fn time_of(item: &Item) -> String {
    item.created_at.map(|at| {
        let (h, m, _) = local_time(at);
        format!("{h:02}:{m:02}")
    }).unwrap_or_default()
}

fn card_of<'b>(cx: &mut Cx<'_, 'b>, id: &str) -> Option<Card<'b>> {
    let item = cx.data.items.get(id)?;
    let m = message(item)?;
    let out = m.get("direction").and_then(Value::as_str) == Some("out");
    let chats = &cx.data.extra.chats;
    let peers = peers(m);
    // A Bot or a group: an old «Nota: » from it is no note (`cardKind`).
    let is_bot = |id: &str| chats.get(id).is_some_and(|c| ["bot", "group"].iter().any(|k| c.get(*k).is_some_and(|b| !b.is_null())));
    // A delegation row: the chat's live state, its title and its mark, as its line said them.
    let line = (out && item.activity.as_ref().is_some_and(|a| a.kind == "agent")).then(|| chat_line(cx, item)).flatten();
    let mut faces: Vec<Face> = Vec::new();
    for p in &peers {
        let members: Vec<String> = chats.get(p).and_then(|c| c.get("group")).and_then(|g| g.get("members")).and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str()).filter(|m| *m != item.conversation_id).map(str::to_string).collect()).unwrap_or_else(|| vec![p.clone()]);
        for member in members {
            if faces.len() == 3 {
                break;
            }
            faces.push(match chats.get(&member) {
                Some(c) => match c.get("bot").filter(|b| !b.is_null()) {
                    Some(bot) => Face::Bot { shape: bot.get("shape").and_then(Value::as_str).unwrap_or("").into(), color: bot.get("color").and_then(Value::as_str).unwrap_or("").into() },
                    None => Face::Chat(crate::sidebar::marks::of_started(c.get("provider").and_then(Value::as_str)).to_string()),
                },
                None => match &line {
                    Some(l) => Face::Chat(l.provider.clone()),
                    None => Face::Gone,
                },
            });
        }
    }
    let names: Vec<String> = peers.iter().map(|p| name_of(chats, p).or_else(|| line.as_ref().map(|l| l.title.clone())).unwrap_or_else(|| item.title.clone())).collect();
    let name = line.as_ref().map(|l| l.title.clone()).filter(|_| peers.len() <= 1).unwrap_or_else(|| cadrega_transcript::join_names(&names));
    let who = if out {
        cadrega_i18n::tf("shell.timeline.to", &[("name", &name)])
    } else {
        cadrega_i18n::tf("shell.timeline.from", &[("name", &name)])
    };
    // Orchestra's agents: chats, never a Bot or a group (their cards keep their own head).
    let orchestra = !peers.is_empty() && !peers.iter().any(|p| is_bot(p)) && faces.iter().all(|f| !matches!(f, Face::Bot { .. }));
    let ink = cx.look.cards.title;
    let tint = match faces.first() {
        Some(Face::Chat(provider)) => crate::sidebar::marks::tint(provider, ink, !cx.look.dark()),
        _ => cx.look.cards.head,
    };
    let time = time_of(item);
    let joined = m.get("joined").and_then(Value::as_bool) == Some(true);
    let kind = card_kind(item, peers.first().is_some_and(|p| is_bot(p)));
    let (word, shimmer) = match (&line, kind) {
        (Some(l), _) => {
            let word = l.state.map(str::to_string).or_else(|| l.at_work.then(|| cadrega_i18n::t("shell.orchestra.running").to_string())).or_else(|| kind.and_then(message_kind_label).map(str::to_string));
            let shimmer = l.at_work.then(|| word.as_ref().map_or(0, String::len)).filter(|n| *n > 0);
            cx.out.reads_executions = true;
            (word, shimmer)
        }
        (None, Some("task" | "message")) if out => (Some(if joined { cadrega_i18n::t("shell.timeline.inItsTurn") } else { cadrega_i18n::t("shell.timeline.sent") }.to_string()), None),
        (None, kind) => (kind.and_then(message_kind_label).map(str::to_string), None),
    };
    // A received message whose delivery was dropped says so, quietly, before its time (§7 t).
    let word = if card_dropped(item) { Some(cadrega_i18n::t("shell.timeline.notDelivered").to_string()) } else { word };
    let right = match &word {
        Some(w) if !time.is_empty() => format!("{w} · {time}"),
        Some(w) => w.clone(),
        None => time.clone(),
    };
    // The text it draws, and whether the rest is elsewhere (§7 p).
    let (text, more, line_kind) = card_text_ref(item);
    let open = cx.disclosures.resolve(&format!("card:{}", item.id), &[], false);
    let reach: Vec<(String, String)> = peers.iter().zip(&names).filter(|(p, _)| chats.contains_key(p.as_str()) && **p != item.conversation_id).map(|(p, n)| (p.clone(), n.clone())).collect();
    let doing = line.as_ref().and_then(|l| l.doing.clone());
    Some(Card { item, out, who, name, faces, orchestra, tint, right, word, time, shimmer, text, more, line: line_kind, kind, open, reach, doing })
}

/// A band of cards from `y` (the band's own space above and below included): its height.
pub fn band(cx: &mut Cx, ids: &[String], direction: Direction, y: f32) -> f32 {
    let width = cx.out.width - 2. * INSET;
    let cards: Vec<Card> = ids.iter().filter_map(|id| card_of(cx, id)).collect();
    if cards.is_empty() {
        return 0.;
    }
    let n = cards.len();
    let layout = band_layout(f64::from(width), n);
    let (cw, per_line) = (layout.card as f32, layout.per_line);
    let ow = open_width(f64::from(width)) as f32;
    let right = direction == Direction::Out;
    let sheet_w = |open: bool| (if open { ow } else { cw }) - 2. * (BORDER + PAD);
    // What the Orchestra heads give up: each extended card its own, the closed ones the
    // furthest step any of them needs (v7 `fitAll`: cards side by side keep the same head).
    let widths: Vec<Option<Widths>> = cards.iter().enumerate().map(|(i, c)| c.orchestra.then(|| widths_of(cx, c, i, n))).collect();
    let closed_fit = widths.iter().filter_map(|w| Some(fit_for(w.as_ref()?, cw, n))).max().unwrap_or_default();
    let fit_at = |i: usize, open: bool| match (&widths[i], open) {
        (Some(w), true) => fit_for(w, ow, n),
        (Some(_), false) => closed_fit,
        (None, _) => Fit::Whole,
    };
    // The lines, in the band's order: an extended card alone, closed ones `per_line` at a time.
    let mut lines: Vec<Vec<usize>> = Vec::new();
    for (i, c) in cards.iter().enumerate() {
        match lines.last_mut() {
            Some(line) if !c.open && line.len() < per_line && line.iter().all(|&j| !cards[j].open) => line.push(i),
            _ => lines.push(vec![i]),
        }
    }
    // Where each card goes.
    let mut places: Vec<(Rect, bool)> = vec![(Rect::default(), false); n];
    let mut line_of = vec![0; n];
    let mut top = TOP;
    for (l, line) in lines.iter().enumerate() {
        let mut h: f32 = 0.;
        let widths: Vec<f32> = line.iter().map(|&i| if cards[i].open { ow } else { cw }).collect();
        let total = widths.iter().sum::<f32>() + LINE_GAP * (line.len() as f32 - 1.);
        let mut x = if right { INSET + width - total } else { INSET };
        for (&i, &w) in line.iter().zip(&widths) {
            let ch = if cards[i].open {
                let sheet = sheet_of(cx, &cards[i], true, sheet_w(true));
                BORDER + PAD + HEAD + HEAD_GAP + sheet.height + PAD + BORDER
            } else {
                CLOSED
            };
            places[i] = (rect(x, y + top, w, ch), cards[i].open);
            line_of[i] = l;
            x += w + LINE_GAP;
            h = h.max(ch);
        }
        top += h + LINE_GAP;
    }
    let height = top - LINE_GAP + BOTTOM;
    // A change of shape since the last frame: everything moves from where it was drawn.
    let now = cx.now;
    let still = cx.settings.reduced_motion || cx.settings.frozen;
    let changed = cards.iter().zip(&places).any(|(c, p)| cx.state.cards.drawn.get(&c.item.id).is_some_and(|d| d.1 != p.1));
    if changed && !still {
        let at = progress(cx.state.cards.moving.as_ref(), now);
        let from: HashMap<String, (Rect, bool)> = cards
            .iter()
            .filter_map(|c| {
                let was = *cx.state.cards.drawn.get(&c.item.id)?;
                // A move under way starts again from where it is.
                let mid = cx.state.cards.moving.as_ref().and_then(|m| m.from.get(&c.item.id)).map_or(was.0, |f| lerp(f.0, was.0, at));
                Some((c.item.id.clone(), (mid, was.1)))
            })
            .collect();
        let from_height = cx.state.cards.height.unwrap_or(height);
        let from_height = cx.state.cards.moving.as_ref().map_or(from_height, |m| m.from_height + (from_height - m.from_height) * at);
        cx.state.cards.moving = Some(Moving { from, from_height, since: now });
    }
    cx.state.cards.drawn = cards.iter().zip(&places).map(|(c, p)| (c.item.id.clone(), *p)).collect();
    cx.state.cards.height = Some(height);
    let p = progress(cx.state.cards.moving.as_ref(), now);
    if p >= 1. || still {
        cx.state.cards.moving = None;
    } else {
        cx.out.animating = true;
    }
    let moving = cx.state.cards.moving.clone();
    // Arrival: a message that has just come, once (the freshness of the open views, in every
    // view), as v7 brings it in (`arrivals`).
    let fresh: Vec<usize> = (0..n).filter(|&i| cx.state.cards.seen.insert(cards[i].item.id.clone()) && !cx.settings.frozen && is_fresh_card(cards[i].item.created_at, now)).collect();
    if !fresh.is_empty() {
        let boxes: Vec<(f32, f32, bool, usize)> = (0..n).map(|i| (places[i].0.x - INSET, places[i].0.w, cards[i].out, line_of[i])).collect();
        // The last one still coming in this band: the next waits its turn after it.
        let before = cards.iter().filter_map(|c| cx.state.cards.arrivals.get(&c.item.id)).filter(|a| a.at + APPEAR_MS + SLIDE_MS > now).max_by(|a, b| a.at.total_cmp(&b.at)).copied();
        for (id, a) in arrivals(&boxes, &fresh, width, now, before, cx.settings.reduced_motion) {
            cx.state.cards.arrivals.insert(cards[id].item.id.clone(), a);
        }
    }
    // Where each card is drawn this frame (moving too), for the reading position.
    let mut anchors: Vec<(String, f32, f32, bool)> = cards.iter().zip(&places).map(|(c, (r, open))| (c.item.id.clone(), r.y, r.h, *open)).collect();
    // The cards that keep their shape first, the one changing above them.
    let mut order: Vec<usize> = (0..n).collect();
    let morphs = |i: &usize| moving.as_ref().and_then(|m| m.from.get(&cards[*i].item.id)).is_some_and(|f| f.1 != places[*i].1);
    order.sort_by_key(|i| morphs(i));
    for i in order {
        let c = &cards[i];
        let (to, open) = places[i];
        let from = moving.as_ref().and_then(|m| m.from.get(&c.item.id)).copied();
        let r = match from {
            Some(f) => lerp(f.0, to, p),
            None => to,
        };
        anchors[i].1 = r.y;
        anchors[i].2 = r.h;
        let mark = cx.out.mark();
        // Its targets first: what its hover shows names them.
        let hits = targets(cx, c, r, open);
        chrome(cx, c, r, hits.sheet);
        match from.filter(|f| f.1 != open) {
            // Its shape changes: the box moves and resizes, the two pictures cross-fade.
            Some(f) => {
                let fade = moving.as_ref().map_or(1., |m| curve((((now - m.since) / MORPH_MS) as f32).clamp(0., 1.)));
                for (shape, alpha) in [(f.1, 1. - fade), (open, fade)] {
                    if alpha <= 0. {
                        continue;
                    }
                    let w = if shape { ow } else { cw };
                    let x = if c.out { r.x + r.w - w } else { r.x };
                    let pm = cx.out.mark();
                    // At its full height, uncovered as the box grows.
                    let full = rect(x, r.y, w, if shape { if open { to.h } else { f.0.h } } else { CLOSED });
                    picture(cx, c, i, n, shape, full, sheet_w(shape), fit_at(i, shape), hits);
                    cx.out.clip_since(&pm, r);
                    cx.out.fade_since(&pm, alpha);
                }
            }
            None => picture(cx, c, i, n, open, r, sheet_w(open), fit_at(i, open), hits),
        }
        focus(cx, c, r, open, hits);
        // Coming in (v7 `animateIn`): shown where it enters, then slid to its place.
        if let Some(&a) = cx.state.cards.arrivals.get(&c.item.id) {
            match arrival_at(a, now, cx.settings.reduced_motion) {
                None => {
                    cx.state.cards.arrivals.remove(&c.item.id);
                }
                Some((alpha, dx)) => {
                    // Waiting its turn it shows nothing: no frames until it starts, and nothing
                    // to press, point at or reach by the keyboard where it will be.
                    if now < a.at {
                        cx.out.header_at = Some(cx.out.header_at.map_or(a.at, |at| at.min(a.at)));
                        cx.out.inert_since(&mark);
                    } else {
                        cx.out.animating = true;
                    }
                    cx.out.shift(&mark, dx, 0.);
                    cx.out.fade_since(&mark, alpha);
                }
            }
        }
    }
    cx.out.anchors = anchors;
    match &moving {
        Some(m) => m.from_height + (height - m.from_height) * p,
        None => height,
    }
}

/// v7's slide, `cubic-bezier(0.55, 0, 0.2, 1)`.
fn slide(t: f32) -> f32 {
    bezier(0.55, 0., 0.2, 1., t)
}

/// v7's appearing, `cubic-bezier(0.2, 0.8, 0.2, 1)`.
fn appear(t: f32) -> f32 {
    bezier(0.2, 0.8, 0.2, 1., t)
}

/// When, as a share of the slide, a card has covered `share` of its way (v7 `clearAt`).
fn clear_at(share: f32) -> f32 {
    (0..=100).map(|k| k as f32 / 100.).find(|t| slide(*t) >= share).unwrap_or(1.)
}

/// Where the cards that have just come enter and when (v7 `animateIn`). `boxes`: every card of
/// the band, its x from the band's inside left, its width, sent or not, its line; `fresh`: those
/// coming in, in the band's order; `inner`: the band's inside width; `before`: the last card
/// still coming in this band, after which the first of these waits its turn.
///
/// A sent card enters at the band's left and slides right, a received one at its right and
/// slides left; never across a card already shown (one that was there, or came in before it):
/// it enters just past it. v7's sent band is reversed (its first card at the right end), so its
/// cards never cross; the app keeps a band in its order, so a sent card after another enters by
/// it, where it stays. A card appears 560 ms after the one before, or once that one has left
/// the spot it enters at. With reduced motion they all fade in at once, where they are.
fn arrivals(boxes: &[(f32, f32, bool, usize)], fresh: &[usize], inner: f32, now: f64, before: Option<Arrival>, reduced: bool) -> Vec<(usize, Arrival)> {
    if reduced {
        return fresh.iter().map(|&i| (i, Arrival { at: now, dx: 0., start: boxes[i].0, line: boxes[i].3 })).collect();
    }
    let mut out: Vec<(usize, Arrival)> = Vec::new();
    let mut prev = before;
    for (k, &i) in fresh.iter().enumerate() {
        let (x, w, sent, line) = boxes[i];
        // Shown before it: a card that was there, or one of these that came in earlier.
        let shown = |j: usize| j != i && boxes[j].3 == line && fresh.iter().position(|&f| f == j).is_none_or(|at| at < k);
        let start = if sent {
            let wall = (0..boxes.len()).filter(|&j| shown(j) && boxes[j].0 < x).map(|j| boxes[j].0 + boxes[j].1 + LINE_GAP).fold(0f32, f32::max);
            x.min(wall)
        } else {
            let wall = (0..boxes.len()).filter(|&j| shown(j) && boxes[j].0 > x).map(|j| boxes[j].0 - LINE_GAP).fold(inner, f32::min);
            x.max(wall - w)
        };
        let dx = (start - x).round();
        let mut at = now;
        if let Some(p) = prev {
            at = (p.at + STAGGER_MS).max(now);
            // A card appears only once the one before has left the spot it enters at.
            if p.dx != 0. && p.line == line && (start - p.start).abs() < w {
                let need = ((0.94 * w + LINE_GAP) / p.dx.abs()).min(1.);
                at = at.max(p.at + APPEAR_MS + SLIDE_MS * f64::from(clear_at(need)));
            }
        }
        let a = Arrival { at, dx, start, line };
        out.push((i, a));
        prev = Some(a);
    }
    out
}

/// A card coming in at `now`: how much of it shows and how far from its place along x; None
/// once it is in (with reduced motion it only fades in, where it is).
fn arrival_at(a: Arrival, now: f64, reduced: bool) -> Option<(f32, f32)> {
    let t = now - a.at;
    if reduced {
        return (t < REDUCED_MS).then(|| (((t / REDUCED_MS) as f32).clamp(0., 1.), 0.));
    }
    let total = APPEAR_MS + if a.dx != 0. { SLIDE_MS } else { 0. };
    if t >= total {
        return None;
    }
    if t < APPEAR_MS {
        return Some((appear((t.max(0.) / APPEAR_MS) as f32), a.dx));
    }
    Some((1., a.dx * (1. - slide(((t - APPEAR_MS) / SLIDE_MS) as f32))))
}

/// Where each card of a band would stand before it is laid out (a band renamed by a page of
/// history put before it): an extended card at the height it was last laid out at (`open`),
/// every other closed. Each card's top in the band, and the band's height.
pub fn estimate(ids: &[String], open: &HashMap<String, f32>, row_width: f32) -> (Vec<f32>, f32) {
    let per_line = band_layout(f64::from(row_width - 2. * INSET), ids.len()).per_line;
    let mut tops = Vec::with_capacity(ids.len());
    let (mut top, mut in_line) = (TOP, 0);
    for (n, id) in ids.iter().enumerate() {
        match open.get(id) {
            Some(h) => {
                if in_line > 0 {
                    top += CLOSED + LINE_GAP;
                }
                tops.push(top);
                top += h + LINE_GAP;
                in_line = 0;
            }
            None => {
                if in_line == per_line {
                    top += CLOSED + LINE_GAP;
                    in_line = 0;
                }
                tops.push(top);
                in_line += 1;
            }
        }
        let _ = n;
    }
    if in_line > 0 {
        top += CLOSED + LINE_GAP;
    }
    (tops, top - LINE_GAP + BOTTOM)
}

fn progress(moving: Option<&Moving>, now: f64) -> f32 {
    moving.map_or(1., |m| curve((((now - m.since) / MOVE_MS) as f32).clamp(0., 1.)))
}

fn lerp(a: Rect, b: Rect, t: f32) -> Rect {
    let l = |x: f32, y: f32| x + (y - x) * t;
    rect(l(a.x, b.x), l(a.y, b.y), l(a.w, b.w), l(a.h, b.h))
}

fn sheet_rect(r: Rect) -> Rect {
    let top = BORDER + PAD + HEAD + HEAD_GAP;
    rect(r.x + BORDER + PAD, r.y + top, r.w - 2. * (BORDER + PAD), (r.h - top - PAD - BORDER).max(0.))
}

/// The head's row in a card's box `r`: the card's inside, 22 px.
fn head_rect(r: Rect) -> Rect {
    rect(r.x + BORDER + PAD, r.y + BORDER + PAD, r.w - 2. * (BORDER + PAD), HEAD)
}

/// What the head's light covers, and where a press opens the chat (`.head::before`, 3 px past
/// the head on each side and 4 above and below).
fn light_rect(r: Rect) -> Rect {
    let h = head_rect(r);
    rect(h.x - LIGHT_PAST.0, h.y - LIGHT_PAST.1, h.w + 2. * LIGHT_PAST.0, h.h + 2. * LIGHT_PAST.1)
}

/// A card's two targets (v7): its head (opens the chat, when there is one to open) and its sheet
/// (extends and reduces it).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Hits {
    head: Option<usize>,
    sheet: usize,
    /// How many chats the head opens: from two, a press is a choice and the hover says «Apri ↗».
    choices: usize,
}

/// The frame, the sheet in it, and the sheet's light under the pointer (`.h-light .sheet:hover`:
/// the title's ink at 4 % into the sheet).
fn chrome(cx: &mut Cx, c: &Card, r: Rect, sheet_hit: usize) {
    let look = &cx.look.cards;
    let (frame, sheet) = if c.out { (&look.frame_out, &look.sheet_out) } else { (&look.frame_in, &look.sheet_in) };
    let corners = cx.look.corners;
    cx.out.op(Paint::Surface { rect: r, surface: Box::new(frame.clone()), corners });
    let st = St::new(Font::sans(12.), Some(17.), cx.look.cards.head).radius(20.);
    cx.out.block(if c.out { "message-card.out" } else { "message-card" }, r, st);
    let s = sheet_rect(r);
    cx.out.op(Paint::Surface { rect: s, surface: Box::new(sheet.clone()), corners });
    let lit = cx.look.cards.sheet_light;
    cx.out.op(Paint::Quad { rect: s, fill: lit, radius: SHEET_RADIUS, border: [0.; 4], border_color: lit });
    if let Some(op) = cx.out.ops.last_mut() {
        op.vis = Vis::Hover(sheet_hit);
    }
}

/// What a card shows at a shape, its box `r`: the head and the sheet's content, its fade and
/// its chevron.
#[allow(clippy::too_many_arguments)]
fn picture(cx: &mut Cx, c: &Card, i: usize, n: usize, open: bool, r: Rect, sheet_w: f32, fit: Fit, hits: Hits) {
    head(cx, c, i, n, r, fit, hits);
    let sheet = sheet_of(cx, c, open, sheet_w);
    let s = sheet_rect(r);
    let mark = cx.out.mark();
    absorb(&mut cx.out, &sheet.out, s.x, s.y);
    // `.sheet { overflow: hidden }`.
    let shown = rect(s.x, s.y, s.w, if open { sheet.height } else { SHEET });
    cx.out.clip_since(&mark, shown);
    let look = &cx.look.cards;
    let ground = if c.out { &look.sheet_out } else { &look.sheet_in }.fill.at(1.);
    if !open {
        // A 36 px fade into the sheet at its bottom; under the pointer 58 px into the lit sheet,
        // its colour from 58 % (v7 `.card:not(.open) .sheet:hover::after`).
        let from = if c.out { &look.sheet_out } else { &look.sheet_in }.fill.at((SHEET - FADE) / SHEET);
        let bottom = s.y + SHEET;
        cx.out.op(Paint::Gradient { rect: rect(s.x, bottom - FADE, s.w, FADE), stops: vec![(Hsla { a: 0., ..from }, 0.), (ground, 1.)], radius: [0., 0., SHEET_RADIUS, SHEET_RADIUS] });
        if let Some(op) = cx.out.ops.last_mut() {
            op.vis = Vis::NotHover(hits.sheet);
        }
        let lit = mix(look.title, ground, look.title.a * 0.04);
        cx.out.op(Paint::Gradient { rect: rect(s.x, bottom - FADE_HOVER, s.w, FADE_HOVER), stops: vec![(Hsla { a: 0., ..lit }, 0.), (lit, 0.58), (lit, 1.)], radius: [0., 0., SHEET_RADIUS, SHEET_RADIUS] });
        if let Some(op) = cx.out.ops.last_mut() {
            op.vis = Vis::Hover(hits.sheet);
        }
    }
    // The chevron at its foot under the pointer: `⌄` to extend, `⌃` to reduce (v7 `.ext-hint`).
    let foot = shown.y + shown.h - CHEVRON_FOOT - CHEVRON;
    cx.out.op(Paint::Svg { rect: rect(s.x + (s.w - CHEVRON) / 2., foot, CHEVRON, CHEVRON), markup: if open { CHEVRON_UP } else { CHEVRON_DOWN }, color: look.head });
    let vis = nudge(cx, hits.sheet, 0, 5);
    if let Some(op) = cx.out.ops.last_mut() {
        op.vis = vis;
        op.clip = Some(shown);
    }
}

/// What shows under the pointer over hit `h`, coming (dx, dy) px into place; with reduced motion
/// it only shows, where it is.
fn nudge(cx: &Cx, h: usize, dx: i8, dy: i8) -> Vis {
    if cx.settings.reduced_motion { Vis::Hover(h) } else { Vis::Nudge(h, dx, dy) }
}

/// The head, laid out once while it says the same and placed at the card's box. `target`: its
/// hit, when it opens a chat (what its hover shows names it).
#[allow(clippy::too_many_arguments)]
fn head(cx: &mut Cx, c: &Card, i: usize, n: usize, r: Rect, fit: Fit, hits: Hits) {
    use std::hash::{Hash, Hasher};
    let target = hits.head;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let tint = gpui::Rgba::from(c.tint);
    (&c.who, &c.right, c.shimmer, c.faces.len(), i, n, r.w.to_bits(), cx.look.stamp, cx.settings.frozen).hash(&mut h);
    (c.orchestra, fit, [tint.r, tint.g, tint.b, tint.a].map(f32::to_bits), c.out, target, hits.choices, cx.settings.reduced_motion).hash(&mut h);
    let sig = h.finish();
    let kept = cx.state.cards.heads.get(&c.item.id).filter(|(s, _)| *s == sig).map(|(_, o)| o.clone());
    let part = match kept {
        Some(part) => part,
        None => {
            let saved = std::mem::replace(&mut cx.out, Out::new(r.w));
            let at = rect(0., 0., r.w, r.h);
            if let Some(h) = target {
                // The row lit under the pointer, under everything it holds.
                let lit = cx.look.cards.light;
                cx.out.op(Paint::Quad { rect: light_rect(at), fill: lit, radius: LIGHT_RADIUS, border: [0.; 4], border_color: lit });
                if let Some(op) = cx.out.ops.last_mut() {
                    op.vis = Vis::Hover(h);
                }
            }
            if c.orchestra {
                lay_orchestra_head(cx, c, i, n, at, fit, hits);
            } else {
                lay_head(cx, c, i, n, at, hits);
            }
            let part = Arc::new(std::mem::replace(&mut cx.out, saved));
            cx.state.cards.heads.insert(c.item.id.clone(), (sig, part.clone()));
            part
        }
    };
    absorb(&mut cx.out, &part, r.x, r.y);
}

/// A text box just added (a head's name) takes the title's ink while hit `h` is under the
/// pointer, and is cut at `cut` (its room beside the hover's words) from half way.
fn inked_on_hover(out: &mut Out, h: Option<usize>, ink: Hsla, cut: Option<Cut>) {
    if let Some(h) = h
        && let Some(Paint::Text { hover, .. }) = out.ops.last_mut().map(|op| &mut op.paint)
    {
        *hover = Some(TextHover { hit: h, ink, cut });
    }
}

/// The words a head says under the pointer (v7 `.go-hint`): «Apri la chat», or «Apri» (`short`:
/// the time gone, or a choice of chats).
fn go_words(short: bool) -> &'static str {
    if short { cadrega_i18n::t("common.open") } else { cadrega_i18n::t("shell.panel.openChat") }
}

/// The width of a head's hover words with their arrow.
fn go_width(cx: &mut Cx, short: bool) -> f32 {
    let font = Font::sans(12.).weight(550);
    let st = St::new(font, Some(17.), cx.look.cards.title);
    cx.text(&[span(go_words(short), font, cx.look.cards.title, "message-card-go", &st)], Flow::one_line(17., font), None, Role::Marker).width + GO_GAP + GO_ICON
}

/// What a head shows instead of its state while it is under the pointer (v7 `.go-hint`): «Apri
/// la chat ↗», or «Apri ↗» (`short`), ending at `end`, from 5 px to the right; what it stands
/// in place of (`since`) fades out meanwhile.
fn go_hint(cx: &mut Cx, h: usize, end: f32, top: f32, short: bool, since: &Mark0) {
    cx.out.vis_since(since, Vis::NotHover(h), true);
    let ink = cx.look.cards.title;
    let font = Font::sans(12.).weight(550);
    let st = St::new(font, Some(17.), ink).ws("nowrap");
    let laid = cx.text(&[span(go_words(short), font, ink, "message-card-go", &st)], Flow::one_line(17., font), None, Role::Marker);
    let w = laid.width;
    let x = end - GO_ICON - GO_GAP - w;
    let y = top + (HEAD - 17.) / 2.;
    let mark = cx.out.mark();
    let t = cx.out.text(laid, x, y, Vec::new());
    cx.out.text_block("message-card-go", rect(x, y, w + GO_GAP + GO_ICON, 17.), st, t);
    cx.out.op(Paint::Svg { rect: rect(end - GO_ICON, top + (HEAD - GO_ICON) / 2., GO_ICON, GO_ICON), markup: EXT, color: ink });
    let vis = nudge(cx, h, 5, 0);
    cx.out.vis_since(&mark, vis, false);
}

/// A head's name laid out in `room`, with the cut it takes under the pointer: no further than
/// `PART_GAP` before the hover's words (`hint`: their width; none without a target).
fn name_laid(cx: &mut Cx, spans: &[Span], font: Font, room: f32, end: f32, x: f32, hint: Option<f32>) -> (Laid1, Option<Cut>) {
    let lay = |cx: &mut Cx, w: f32| cx.text(spans, Flow::one_line(17., font).ellipsis(), Some(w.max(0.)), Role::Block);
    let laid = lay(cx, room);
    let cut = hint.and_then(|hint| {
        let hovered = room.min(end - hint - PART_GAP - x);
        lay(cx, hovered).cut.map(|(at, cx, p)| (at, cx, Arc::new(p)))
    });
    (laid, cut)
}

/// A Bot's head: the arrow, the face(s), «da …», the kind or state and the time, the counter;
/// under the pointer, as an Orchestra head, lit, its words inked, «Apri la chat ↗» in place of
/// what it says on the right.
fn lay_head(cx: &mut Cx, c: &Card, i: usize, n: usize, r: Rect, hits: Hits) {
    let target = hits.head;
    let short = r.w <= NARROW || hits.choices > 1;
    let look = &cx.look.cards;
    let (head_ink, kind_ink, arrow_ink, count_ink, count_ground) = (look.head, look.kind, if c.out { look.head } else { look.arrow_in }, look.count, look.count_ground);
    let title_ink = look.title;
    let font = Font::sans(12.);
    let line = 17.;
    let st = St::new(font, Some(line), head_ink).ws("nowrap");
    let (left, right) = (r.x + BORDER + PAD + 6., r.x + r.w - BORDER - PAD - 6.);
    // The line in the middle of the 22 px head.
    let top = r.y + BORDER + PAD + (HEAD - line) / 2.;
    let mut x = left;
    // The arrow.
    let arrow = cx.text(&[span(if c.out { "↗" } else { "↙" }, font, arrow_ink, "message-card-arrow", &st)], Flow::one_line(line, font), None, Role::Marker);
    let aw = arrow.width;
    cx.out.text(arrow, x, top, Vec::new());
    x += aw + 5.;
    // The faces, 13 px.
    let mode = if cx.look.dark() { crate::kit::Mode::Dark } else { crate::kit::Mode::Light };
    for f in &c.faces {
        let fr = rect(x, top + 2., 13., 13.);
        match f {
            Face::Bot { shape, color } => {
                let s = crate::kit::faces::shape(shape);
                if let Some(markup) = crate::kit::faces::still_markup(s, crate::kit::faces::color(color), mode, 13.) {
                    cx.out.op(Paint::Picture { rect: fr, markup: markup.into(), tilt: None });
                }
            }
            Face::Chat(provider) => cx.out.op(Paint::Svg { rect: fr, markup: crate::sidebar::marks::markup(provider), color: head_ink }),
            Face::Gone => cx.out.op(Paint::Quad { rect: fr, fill: cx.look.border_strong, radius: 6.5, border: [0.; 4], border_color: cx.look.border_strong }),
        }
        x += 13. + 3.;
    }
    if !c.faces.is_empty() {
        x += 2.;
    }
    // From the right: the counter, then the kind or state and the time.
    let mut end = right;
    let said = cx.out.mark();
    if n > 1 {
        end -= count_pill(cx, i, n, end, top + 1., 15., count_ink, count_ground) + 5.;
    }
    let kst = st.clone().color(kind_ink);
    let kind = cx.text(&[span(c.right.clone(), font, kind_ink, "message-card-kind", &kst)], Flow::one_line(line, font), None, Role::Block);
    let kw = kind.width;
    let shimmers = shimmer_of(cx, c, &kind);
    let t = cx.out.text(kind, end - kw, top, shimmers);
    cx.out.text_block("message-card-kind", rect(end - kw, top, kw, line), kst, t);
    end -= kw + 5.;
    if let Some(h) = target {
        go_hint(cx, h, right, r.y + BORDER + PAD, short, &said);
    }
    // The peer's name, cut with «…» in what is left (under the pointer, before the hover's words).
    let hint = target.map(|_| go_width(cx, short));
    let (who, cut) = name_laid(cx, &[span(c.who.clone(), font, head_ink, "message-card-who", &st)], font, end - x, right, x, hint);
    let ww = who.width;
    let t = cx.out.text(who, x, top, Vec::new());
    inked_on_hover(&mut cx.out, target, title_ink, cut);
    cx.out.text_block("message-card-who", rect(x, top, ww, line), st, t);
}

/// The counter `i/n` in its pill, ending at `end`: its width.
#[allow(clippy::too_many_arguments)]
fn count_pill(cx: &mut Cx, i: usize, n: usize, end: f32, y: f32, h: f32, ink: Hsla, ground: Hsla) -> f32 {
    let cfont = Font::sans(11.).tnum();
    let pad = 6.;
    let cst = St::new(cfont, Some(15.), ink).bg(Some(ground)).radius(999.).pad([0., pad, 0., pad]);
    let laid = cx.text(&[span(format!("{}/{n}", i + 1), cfont, ink, "message-card-count", &cst)], Flow::one_line(15., cfont), None, Role::Marker);
    let w = laid.width + 2. * pad;
    let pr = rect(end - w, y, w, h);
    cx.out.op(Paint::Quad { rect: pr, fill: ground, radius: h / 2., border: [0.; 4], border_color: ground });
    let t = cx.out.text(laid, pr.x + pad, pr.y + (h - 15.) / 2., Vec::new());
    cx.out.text_block("message-card-count", pr, cst, t);
    w
}

/// The shimmer over a sent card's state word while its chat works.
fn shimmer_of(cx: &Cx, c: &Card, kind: &Laid1) -> Vec<Shimmer> {
    match c.shimmer {
        Some(len) if !cx.settings.frozen => {
            let w = kind.para.items.iter().filter(|it| it.range.end <= len).map(|it| it.width()).sum::<f32>();
            vec![Shimmer { range: 0..len, x: 0., w, base: cx.look.shimmer_base, shine: cx.look.shimmer_shine, band: 0.15 }]
        }
        _ => Vec::new(),
    }
}

/// What a head gives up, in this order, while the chat's name has no room for `NAME_MIN` of
/// itself (v7 `FIT`, `fit-count` then `fit-time`): the counter, then the time. Each step keeps
/// the ones before; from `NoTime` the hover says «Apri ↗».
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
enum Fit {
    #[default]
    Whole,
    NoCount,
    NoTime,
}

/// What an Orchestra head's fit is measured from: the chat's name whole, the kind's word,
/// the time with what joins it (« · 03:43»), the counter's pill.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Widths {
    name: f32,
    word: f32,
    time: f32,
    count: f32,
}

/// The chat's name: the part before « · » brighter and at 500 (v7 `.nm .area`, `--mc-name`), the
/// rest in the head's ink; a name without « · » brighter whole.
fn name_spans(c: &Card, font: Font, area_ink: Hsla, rest_ink: Hsla, st: &St) -> Vec<Span> {
    match c.name.find(" · ").filter(|at| *at > 0) {
        Some(at) => vec![
            span(c.name[..at].to_string(), font.weight(500), area_ink, "message-card-who", st),
            span(c.name[at..].to_string(), font, rest_ink, "message-card-who", st),
        ],
        None => vec![span(c.name.clone(), font.weight(500), area_ink, "message-card-who", st)],
    }
}

/// The time as the head says it after the word.
fn time_text(c: &Card) -> String {
    match (&c.word, c.time.is_empty()) {
        (_, true) => String::new(),
        (Some(_), false) => format!(" · {}", c.time),
        (None, false) => c.time.clone(),
    }
}

/// The widths of an Orchestra head's parts, measured once while it says the same.
fn widths_of(cx: &mut Cx, c: &Card, i: usize, n: usize) -> Widths {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (&c.name, &c.word, &c.time, i, n, cx.look.stamp).hash(&mut h);
    let sig = h.finish();
    if let Some((s, w)) = cx.state.cards.widths.get(&c.item.id)
        && *s == sig
    {
        return *w;
    }
    let font = Font::sans(12.);
    let st = St::new(font, Some(17.), cx.look.cards.head).ws("nowrap");
    let one = |cx: &mut Cx, spans: &[Span], f: Font| cx.text(spans, Flow::one_line(17., f), None, Role::Block).max_width();
    let ink = cx.look.cards.head;
    let name = one(cx, &name_spans(c, font, ink, ink, &st), font);
    let word = c.word.as_ref().map_or(0., |w| one(cx, &[span(w.clone(), font, ink, "message-card-kind", &st)], font));
    let time = time_text(c);
    let time = if time.is_empty() { 0. } else { one(cx, &[span(time, font, ink, "message-card-kind", &st)], font) };
    let cfont = Font::sans(11.).tnum();
    let count = if n > 1 { one(cx, &[span(format!("{}/{n}", i + 1), cfont, ink, "message-card-count", &st)], cfont) + 12. } else { 0. };
    let w = Widths { name, word, time, count };
    cx.state.cards.widths.insert(c.item.id.clone(), (sig, w));
    w
}

/// The room an Orchestra head `card_w` wide leaves the chat's name at a fit: the head's inside
/// less the mark (17 + 7), the kind and the counter with the 6 px before each.
fn name_room(w: &Widths, card_w: f32, n: usize, fit: Fit) -> f32 {
    let inner = card_w - 2. * (BORDER + PAD) - HEAD_LEFT - HEAD_RIGHT;
    let kind = w.word + if fit >= Fit::NoTime { 0. } else { w.time };
    let kind = if kind > 0. { kind + PART_GAP } else { 0. };
    let count = if n > 1 && fit < Fit::NoCount { w.count + PART_GAP } else { 0. };
    inner - (ICON + ICON_GAP) - kind - count
}

/// The first fit that leaves the chat's name `NAME_MIN` (or all of it, when shorter); a step
/// that gives nothing (a lone card's counter, a card with no time) is passed over.
fn fit_for(w: &Widths, card_w: f32, n: usize) -> Fit {
    let need = w.name.min(NAME_MIN);
    for fit in [Fit::Whole, Fit::NoCount, Fit::NoTime] {
        if (fit == Fit::NoCount && n <= 1) || (fit == Fit::NoTime && w.time <= 0.) {
            continue;
        }
        if name_room(w, card_w, n, fit) + 0.5 >= need {
            return fit;
        }
    }
    Fit::NoTime
}

/// `color-mix(in srgb, a p, b)`, both opaque.
fn mix(a: Hsla, b: Hsla, p: f32) -> Hsla {
    let (a, b) = (gpui::Rgba::from(a), gpui::Rgba::from(b));
    gpui::Rgba { r: a.r * p + b.r * (1. - p), g: a.g * p + b.g * (1. - p), b: a.b * p + b.b * (1. - p), a: 1. }.into()
}

/// Where an Orchestra head's mark and its badge go, in a card's box `r`: the 17 px box, the
/// 16 px glyph in it, the 13 px badge on its corner and the 11 px arrow in that.
fn mark_places(r: Rect) -> (Rect, Rect, Rect, Rect) {
    let h = head_rect(r);
    let icon = rect(h.x + HEAD_LEFT, h.y + (HEAD - ICON) / 2., ICON, ICON);
    let glyph = rect(icon.x + (ICON - ICON_GLYPH) / 2., icon.y + (ICON - ICON_GLYPH) / 2., ICON_GLYPH, ICON_GLYPH);
    let badge = rect(icon.x + ICON + BADGE_PAST.0 - BADGE, icon.y + ICON + BADGE_PAST.1 - BADGE, BADGE, BADGE);
    let arrow = rect(badge.x + (BADGE - BADGE_GLYPH) / 2., badge.y + (BADGE - BADGE_GLYPH) / 2., BADGE_GLYPH, BADGE_GLYPH);
    (icon, glyph, badge, arrow)
}

/// The badge's hole in the mark, in the mark's 24 grid (its 16 px glyph is 1.5 units a point): the
/// 13 px disc 6 px past the 17 px box's right and 5 past its bottom, its centre at (16, 15) px of
/// the glyph. What is behind the badge is what is behind the mark: the card's own ground at that
/// height, whatever the card's height, lit with the head (the head's light is under the mark).
const HOLE: (f32, f32, f32) = (24., 22.5, 9.75);

/// A mark's SVG with the badge's hole cut out of it (`{color}` its one colour, as `marks::markup`):
/// made once per mark and kept for the process.
fn holed(markup: &'static str) -> &'static str {
    thread_local! {
        static MADE: std::cell::RefCell<HashMap<usize, &'static str>> = std::cell::RefCell::new(HashMap::new());
    }
    MADE.with(|made| {
        *made.borrow_mut().entry(markup.as_ptr() as usize).or_insert_with(|| {
            let open = markup.find('>').map_or(0, |at| at + 1);
            let close = markup.rfind("</svg>").unwrap_or(markup.len());
            let (cx, cy, r) = HOLE;
            let svg = format!(
                r##"{}<defs><mask id="cadrega-badge-hole" maskUnits="userSpaceOnUse" x="-4" y="-4" width="32" height="32"><rect x="-4" y="-4" width="32" height="32" fill="#fff"/><circle cx="{cx}" cy="{cy}" r="{r}" fill="#000"/></mask></defs><g mask="url(#cadrega-badge-hole)">{}</g></svg>"##,
                &markup[..open],
                &markup[open..close]
            );
            Box::leak(svg.into_boxed_str())
        })
    })
}

/// A chat gone: a quiet disc where its mark would be, in the 24 grid.
const GONE: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><circle cx="12" cy="12" r="12" fill="{color}"/></svg>"#;

/// An Orchestra card's head (v7, header 5, «freccia sul provider»): the chat's provider's mark in
/// its colour with the arrow's badge on its corner (`↗` sent, `↙` received), the chat's name, the
/// kind or the chat's state and the time, the counter. `hits.head`: its hit, when it opens a chat:
/// under the pointer the name takes the title's ink and «Apri la chat ↗» («Apri ↗» for a choice,
/// or once the time went) stands where the state and the counter were, the name ending before it.
#[allow(clippy::too_many_arguments)]
fn lay_orchestra_head(cx: &mut Cx, c: &Card, i: usize, n: usize, r: Rect, fit: Fit, hits: Hits) {
    let target = hits.head;
    let short = fit >= Fit::NoTime || hits.choices > 1;
    let look = cx.look;
    let cards = &look.cards;
    let font = Font::sans(12.);
    let line = 17.;
    let st = St::new(font, Some(line), cards.head).ws("nowrap");
    let row = head_rect(r);
    let text_y = row.y + (HEAD - line) / 2.;
    let right = row.x + row.w - HEAD_RIGHT;
    // The provider's mark, in its colour («Provider a colori»); a chat gone, a quiet disc. The
    // badge's place is cut out of it: the card's ground shows there, lit with the head.
    let (icon, glyph, badge, arrow) = mark_places(r);
    match c.faces.first() {
        Some(Face::Chat(provider)) => cx.out.op(Paint::Svg { rect: glyph, markup: holed(crate::sidebar::marks::markup(provider)), color: c.tint }),
        _ => cx.out.op(Paint::Svg { rect: glyph, markup: holed(GONE), color: look.border_strong }),
    }
    cx.out.block("message-card-mark", icon, st.clone().color(c.tint));
    // The badge's arrow, in the name's ink.
    cx.out.op(Paint::Svg { rect: arrow, markup: if c.out { BADGE_SENT } else { BADGE_RECEIVED }, color: cards.name });
    cx.out.block("message-card-badge", badge, st.clone().color(cards.name).radius(BADGE / 2.));
    // From the right: the counter (until the head gives it up), the kind and the time.
    let mut end = right;
    let said = cx.out.mark();
    if n > 1 && fit < Fit::NoCount {
        let ground = Hsla { a: cards.head.a * 0.16, ..cards.head };
        end -= count_pill(cx, i, n, end, row.y + (HEAD - 15.) / 2., 15., cards.head, ground) + PART_GAP;
    }
    let time = if fit >= Fit::NoTime { String::new() } else { time_text(c) };
    let mut spans = Vec::new();
    if let Some(w) = &c.word {
        spans.push(span(w.clone(), font, cards.head, "message-card-kind", &st));
    }
    if !time.is_empty() {
        spans.push(span(time, font, cards.head, "message-card-kind", &st));
    }
    if !spans.is_empty() {
        let kind = cx.text(&spans, Flow::one_line(line, font), None, Role::Block);
        let kw = kind.width;
        let shimmers = shimmer_of(cx, c, &kind);
        let t = cx.out.text(kind, end - kw, text_y, shimmers);
        cx.out.text_block("message-card-kind", rect(end - kw, text_y, kw, line), st.clone(), t);
        end -= kw + PART_GAP;
    }
    if let Some(h) = target {
        go_hint(cx, h, right, row.y, short, &said);
    }
    // The chat's name, cut with «…» in what is left; under the pointer the title's ink, and an
    // end before the hover's words.
    let nx = icon.x + ICON + ICON_GAP;
    let hint = target.map(|_| go_width(cx, short));
    let (name, cut) = name_laid(cx, &name_spans(c, font, cards.name, cards.head, &st), font, end - nx, right, nx, hint);
    let nw = name.width;
    let t = cx.out.text(name, nx, text_y, Vec::new());
    inked_on_hover(&mut cx.out, target, cards.title, cut);
    cx.out.text_block("message-card-who", rect(nx, text_y, nw, line), st, t);
}

/// A card's targets (v7: «Header → vai alla chat», «Testo → estendi»), in its box `r`: its head
/// (only when one of its chats is here; with none, still the place of what a sent card's chat is
/// doing), its sheet, «Il resto è nella chat» under an extended cut one, its menu anchored to the
/// card (opened by name: the pointer never finds it), and the menu's acts for VoiceOver.
fn targets(cx: &mut Cx, c: &Card, r: Rect, open: bool) -> Hits {
    let item = c.item.id.clone();
    let help = format!("{} {}{}", if c.out { cadrega_i18n::t("shell.timeline.sentTo") } else { cadrega_i18n::t("shell.timeline.receivedFrom") }, c.name, if c.right.is_empty() { String::new() } else { format!(", {}", c.right) });
    let peers: Vec<String> = c.reach.iter().map(|(p, _)| p.clone()).collect();
    let label = match c.reach.as_slice() {
        [] => String::new(),
        [(_, name)] => cadrega_i18n::tf("shell.timeline.openChatWith", &[("name", &(name).to_string())]),
        many => cadrega_i18n::tf("shell.timeline.chooseAChatToOpen", &[("value", &(cadrega_transcript::join_names(&many.iter().map(|(_, n)| n.clone()).collect::<Vec<_>>())).to_string())]),
    };
    let head = if peers.is_empty() {
        // No chat to open from here: the head is no target, only where the tip shows.
        if c.doing.is_some() {
            cx.out.hit(light_rect(r), HitKind::CardHead { item: item.clone(), peers, open, label, help, tip: c.doing.clone() }, false);
        }
        None
    } else {
        Some(cx.out.hit(light_rect(r), HitKind::CardHead { item: item.clone(), peers, open, label, help, tip: c.doing.clone() }, true))
    };
    let s = sheet_rect(r);
    let label = if open { cadrega_i18n::t("shell.timeline.collapseMessage") } else { cadrega_i18n::t("shell.timeline.expandMessage") };
    let sheet = cx.out.hit(s, HitKind::Card { item: c.item.id.clone(), open, tip: None, label: Some(label.to_string()) }, true);
    // §7 p: an answer, a note, a Bot's word and every sent card have the rest in the chat; a
    // received task or message was shortened and its sender holds no more.
    if let Some((words, place)) = rest_line(cx, c, r, open)
        && words != shortened_label()
        && let Some((peer, _)) = c.reach.first()
    {
        cx.out.hit(place, HitKind::CardGo { item: item.clone(), peer: peer.clone() }, true);
    }
    cx.out.hit(r, HitKind::CardMenu { item: item.clone(), open }, false);
    // The menu's acts as VoiceOver offers them on the head and the sheet (no room of their own):
    // to each chat here, and the copy. «Estendi»/«Riduci» is the sheet's own press.
    let none = rect(r.x, r.y, 0., 0.);
    for (peer, name) in &c.reach {
        let label = if c.reach.len() == 1 { cadrega_i18n::t("shell.header.goToChat").to_string() } else { cadrega_i18n::tf("shell.header.goTo", &[("name", &(name).to_string())]) };
        cx.out.hit(none, HitKind::CardAction { item: item.clone(), label, go: Some(peer.clone()) }, false);
    }
    cx.out.hit(none, HitKind::CardAction { item, label: cadrega_i18n::t("shell.header.copyMessage").into(), go: None }, false);
    Hits { head, sheet, choices: c.reach.len() }
}

fn shortened_label() -> &'static str { cadrega_i18n::t("shell.timeline.textShortened") }

/// The quiet last line of an extended cut message, and its place: «Il resto è nella chat», or
/// «Testo abbreviato» for a received task or message its sender shortened (§7 p).
fn rest_line(cx: &mut Cx, c: &Card, r: Rect, open: bool) -> Option<(&'static str, Rect)> {
    if !open || !c.more {
        return None;
    }
    let words = if c.line == Some("short") { shortened_label() } else { cadrega_i18n::t("shell.timeline.theRestIsInThe") };
    let font = Font::sans(12.5);
    let st = St::new(font, Some(18.), cx.look.cards.head);
    let w = cx.text(&[span(words, font, cx.look.cards.head, "message-card-rest", &st)], Flow::one_line(18., font), None, Role::Block).width;
    let s = sheet_rect(r);
    Some((words, rect(s.x + 18., s.y + s.h - OPEN_FOOT - 18., w, 18.)))
}

/// The keyboard's stops on a card, after what it paints: its head (Return opens the chat), then
/// its sheet (Return or Space extends), each with its ring (v7 `:focus-visible`, 2 px around the
/// head's light and around the sheet); and the quiet line under an extended cut message.
fn focus(cx: &mut Cx, c: &Card, r: Rect, open: bool, hits: Hits) {
    let look = cx.look;
    let st = St::new(Font::sans(12.), Some(17.), look.cards.head);
    if let Some(h) = hits.head {
        let b = cx.out.block("message-card-head", light_rect(r), st.clone().radius(LIGHT_RADIUS));
        cx.out.focusable(h, "message-card-head", Ring::Outline { width: 2., offset: 0., color: look.cards.focus, radius: LIGHT_RADIUS }, b, st.clone().radius(LIGHT_RADIUS));
    }
    let s = sheet_rect(r);
    let b = cx.out.block("message-card-sheet", s, st.clone().radius(SHEET_RADIUS));
    cx.out.focusable(hits.sheet, "message-card-sheet", Ring::Outline { width: 2., offset: 0., color: look.cards.focus, radius: SHEET_RADIUS }, b, st.radius(SHEET_RADIUS));
    if let Some((words, place)) = rest_line(cx, c, r, open) {
        let font = Font::sans(12.5);
        let st = St::new(font, Some(18.), look.cards.head);
        let laid = cx.text(&[span(words, font, look.cards.head, "message-card-rest", &st)], Flow::one_line(18., font), None, Role::Block);
        let t = cx.out.text(laid, place.x, place.y, Vec::new());
        cx.out.text_block("message-card-rest", place, st, t);
    }
}

/// A card's sheet at a shape and width, laid out once and kept.
fn sheet_of(cx: &mut Cx, c: &Card, open: bool, w: f32) -> Arc<Sheet> {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (c.item.seq, c.text.len(), c.more, c.kind, c.out, w.to_bits(), cx.look.stamp).hash(&mut h);
    let sig = h.finish();
    let key = (c.item.id.clone(), open);
    if let Some((s, sheet)) = cx.state.cards.sheets.get(&key)
        && *s == sig
    {
        return sheet.clone();
    }
    let sheet = Arc::new(lay_sheet(cx, c, open, w));
    cx.state.cards.sheets.insert(key, (sig, sheet.clone()));
    sheet
}

/// The sheet's content: the title, then the glimpse (closed) or the whole rest (extended).
fn lay_sheet(cx: &mut Cx, c: &Card, open: bool, w: f32) -> Sheet {
    let saved = std::mem::replace(&mut cx.out, Out::new(w));
    let look = cx.look;
    let essence = message_essence(c.text);
    let (pad_top, pad_x) = if open { (15., 18.) } else { (11., 13.) };
    let inner = (w - 2. * pad_x).max(1.);
    let (size, line, gap) = if open { (17., 23., 11.) } else { (15.5, 20., 7.) };
    let font = Font { weight: 600, ..Font::sans(size) };
    let st = St::new(font, Some(line), look.cards.title).ws("normal");
    let title = clamped(cx, &essence.title, font, line, &st, inner, if open { usize::MAX } else { 3 });
    let th = title.height();
    let t = cx.out.text(title, pad_x, pad_top, Vec::new());
    cx.out.text_block("message-card-title", rect(pad_x, pad_top, inner, th), st, t);
    let mut y = pad_top + th;
    if !essence.rest.is_empty() {
        y += gap;
        let text = if open { essence.rest.clone() } else { essence.rest.chars().take(GLIMPSE_CHARS).collect() };
        let mut md = look.md.clone();
        md.metrics = if open { OPEN } else { GLIMPSE };
        md.strong = look.cards.strong;
        let (msize, mline, ink) = if open { (OPEN_TEXT.0, OPEN_TEXT.1, look.cards.open_text) } else { (12.5, 18., look.cards.glimpse) };
        let (laid, escape) = markdown_at(cx.shaper, &md, &[parse(&text)], inner, msize, mline, ink);
        let h = super::rows::absorb_markdown(cx, laid, pad_x, y + escape.0);
        y += escape.0 + h + escape.1;
    }
    // Extended, the line to the rest under the message, and 28 px for its chevron (v7
    // `.card.open .sheet { padding-bottom: 28px }`); closed, its fade is the card's (`picture`).
    let height = if open { y + if c.more { 8. + 18. } else { 0. } + OPEN_FOOT } else { SHEET };
    let out = std::mem::replace(&mut cx.out, saved);
    Sheet { out, height, title: essence.title }
}

/// A title of at most `lines` lines (`-webkit-line-clamp`): cut where the last one ends, with «…».
fn clamped(cx: &mut Cx, text: &str, font: Font, line: f32, st: &St, w: f32, lines: usize) -> Laid1 {
    let lay = |cx: &mut Cx, t: &str| cx.text(&[span(t, font, st.color, "message-card-title", st)], Flow::wrapping(line, font, Wrap::Normal), Some(w), Role::Block);
    let laid = lay(cx, text);
    if laid.para.lines.len() <= lines {
        return laid;
    }
    let end = laid.para.lines[lines - 1].range.end.min(text.len());
    let mut kept = text[..end].trim_end().to_string();
    for _ in 0..24 {
        let attempt = lay(cx, &format!("{kept}…"));
        if attempt.para.lines.len() <= lines || kept.is_empty() {
            return attempt;
        }
        // One word less (or one character, in a word longer than the line).
        let cut = kept.trim_end().rfind(char::is_whitespace).unwrap_or_else(|| kept.char_indices().last().map_or(0, |(i, _)| i));
        kept.truncate(cut);
        kept = kept.trim_end().to_string();
    }
    lay(cx, &format!("{kept}…"))
}

/// A part laid out on its own, added to `out` at (dx, dy): its texts, paint and blocks.
fn absorb(out: &mut Out, part: &Out, dx: f32, dy: f32) {
    let mark = out.mark();
    let (t0, b0) = (out.texts.len(), out.blocks.len());
    out.texts.extend(part.texts.iter().cloned());
    out.metas.extend(part.metas.iter().cloned());
    for op in &part.ops {
        let mut op = op.clone();
        if let Paint::Text { index, .. } = &mut op.paint {
            *index += t0;
        }
        op.alpha *= out.alpha;
        out.ops.push(op);
    }
    let parent = out.parent;
    for b in &part.blocks {
        let mut b = b.clone();
        b.text = b.text.map(|t| t + t0);
        b.marker = b.marker.map(|t| t + t0);
        b.parent = match b.parent {
            Some(p) if p < part.blocks.len() => Some(p + b0),
            _ => parent,
        };
        out.blocks.push(b);
    }
    out.shift(&mark, dx, dy);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_closed_band_is_reserved_from_its_count_alone() {
        // Frame 1 + 7, v7's head 22, gap 6, the 118 px sheet, 7 + 1: v4's lower card.
        assert_eq!((HEAD, SHEET), (22., 118.));
        assert_eq!(CLOSED, 162.);
        // A 760 px row: 728 for the cards, three on a line.
        assert_eq!(closed_height(1, 760.), TOP + 162. + BOTTOM);
        assert_eq!(closed_height(3, 760.), TOP + 162. + BOTTOM);
        assert_eq!(closed_height(4, 760.), TOP + 2. * 162. + 10. + BOTTOM);
        // A narrow column wraps them one a line.
        assert_eq!(closed_height(3, 260.), TOP + 3. * 162. + 2. * 10. + BOTTOM);
    }

    #[test]
    fn a_renamed_band_is_estimated_with_its_extended_cards() {
        let ids: Vec<String> = ["a", "b", "c", "d"].iter().map(|s| s.to_string()).collect();
        // 760: three a line. All closed: a b c on the first line, d on the second.
        let (tops, h) = estimate(&ids, &HashMap::new(), 760.);
        assert_eq!(tops, [TOP, TOP, TOP, TOP + 172.]);
        assert_eq!(h, closed_height(4, 760.));
        // «b» extended at 400: a, then b on its own line, then c d.
        let open: HashMap<String, f32> = [("b".to_string(), 400.)].into();
        let (tops, h) = estimate(&ids, &open, 760.);
        assert_eq!(tops, [TOP, TOP + 172., TOP + 582., TOP + 582.]);
        assert_eq!(h, TOP + 582. + 162. + BOTTOM);
    }

    #[test]
    fn extending_moves_on_apple_s_curve() {
        assert_eq!(curve(0.), 0.);
        assert_eq!(curve(1.), 1.);
        // `cubic-bezier(.32, .72, 0, 1)` is past nine tenths at half its time.
        assert!(curve(0.5) > 0.9 && curve(0.5) < 1.);
        let a = rect(0., 0., 262., 162.);
        let b = rect(0., 172., 626., 400.);
        assert_eq!(lerp(a, b, 0.5), rect(0., 86., 444., 281.));
    }

    /// orchestra-cards-v7 `fitSteps`: while the chat's name has no room for 96 px of itself, the
    /// counter goes, then the time; a step that gives nothing is passed over.
    #[test]
    fn a_head_gives_up_the_counter_then_the_time() {
        let w = Widths { name: 220., word: 52., time: 38., count: 30. };
        // Room at 262 px, one card: 262 - 16 - 11 - 24 = 211, less the kind with its time (96)
        // = 115, enough; at 223: 76 with the time, 114 without.
        assert_eq!(name_room(&w, 262., 1, Fit::Whole), 262. - 16. - 11. - 24. - 96.);
        assert_eq!(fit_for(&w, 262., 1), Fit::Whole);
        assert_eq!(fit_for(&w, 223., 1), Fit::NoTime, "a lone card has no counter to give up");
        // Three on a line: the counter first, then the time.
        assert_eq!(fit_for(&w, 300., 3), Fit::Whole);
        assert_eq!(fit_for(&w, 262., 3), Fit::NoCount);
        assert_eq!(fit_for(&w, 223., 3), Fit::NoTime);
        // A short name needs only itself: at 262 it keeps the counter the long one gives up.
        let short = Widths { name: 40., ..w };
        assert_eq!(fit_for(&short, 262., 3), Fit::Whole);
        // No time: that step gives nothing; past the counter the head keeps what it has.
        let untimed = Widths { time: 0., ..w };
        assert_eq!(fit_for(&untimed, 160., 3), Fit::NoTime);
        assert_eq!(name_room(&untimed, 160., 3, Fit::NoTime), name_room(&untimed, 160., 3, Fit::NoCount));
        // Each step leaves the name more room.
        let rooms: Vec<f32> = [Fit::Whole, Fit::NoCount, Fit::NoTime].map(|f| name_room(&w, 223., 3, f)).to_vec();
        assert!(rooms.windows(2).all(|p| p[1] > p[0]), "{rooms:?}");
        assert_eq!(rooms[1] - rooms[0], w.count + PART_GAP);
        assert_eq!(rooms[2] - rooms[1], w.time);
    }

    /// v7's header 5: the 17 px box 5 px into the head, its 16 px glyph in the middle, the 13 px
    /// badge 6 px past its right and 5 past its bottom, its 11 px arrow in the middle; the name
    /// 7 px after the box; the light 3 px past the head on each side, 4 above and below.
    #[test]
    fn the_mark_carries_its_badge_on_its_corner() {
        let r = rect(100., 50., 262., CLOSED);
        let (icon, glyph, badge, arrow) = mark_places(r);
        assert_eq!(icon, rect(100. + 1. + 7. + 5., 50. + 1. + 7. + 2.5, 17., 17.));
        assert_eq!(glyph, rect(icon.x + 0.5, icon.y + 0.5, 16., 16.));
        assert_eq!(badge, rect(icon.x + 10., icon.y + 9., 13., 13.));
        assert_eq!(arrow, rect(badge.x + 1., badge.y + 1., 11., 11.));
        let h = head_rect(r);
        assert_eq!(h, rect(108., 58., 246., 22.));
        assert_eq!(light_rect(r), rect(105., 54., 252., 30.));
        // The light ends 2 px above the sheet: the two targets never meet.
        assert!(light_rect(r).y + light_rect(r).h < sheet_rect(r).y);
        assert_eq!(sheet_rect(r), rect(108., 50. + 36., 246., SHEET));
    }

    /// v7's glyphs draw: the badge's arrows (↗ sent, ↙ received), the chevrons, the way out.
    #[test]
    fn the_cards_glyphs_draw() {
        for svg in [EXT, CHEVRON_DOWN, CHEVRON_UP, BADGE_SENT, BADGE_RECEIVED] {
            let svg = svg.replace("{color}", "rgba(10,20,30,1)");
            assert!(resvg::usvg::Tree::from_str(&svg, &resvg::usvg::Options::default()).is_ok(), "{svg}");
        }
        assert!(BADGE_SENT.contains(r#"stroke-width="2.7""#) && BADGE_SENT.contains("M7 17 17 7M9.5 7H17v7.5"));
        assert!(BADGE_RECEIVED.contains("M17 7 7 17M14.5 17H7V9.5"));
    }

    /// v7 `animateIn`: a lone sent card enters at the band's left and slides to its place, a lone
    /// received one at its right; received ones that come together enter one after another at
    /// the right, each once the one before has left the spot (or 560 ms after it); a sent card
    /// never crosses one already shown: it enters by it, where it stays.
    #[test]
    fn cards_come_in_as_v7_brings_them() {
        let inner = 728.;
        // One sent card at the right end of a 728 px band: from x 0, 466 px to slide.
        let sent = arrivals(&[(466., 262., true, 0)], &[0], inner, 1000., None, false);
        assert_eq!(sent, vec![(0, Arrival { at: 1000., dx: -466., start: 0., line: 0 })]);
        // One received at the left: from the band's right end.
        let received = arrivals(&[(0., 262., false, 0)], &[0], inner, 1000., None, false);
        assert_eq!(received[0].1.dx, 466.);
        // Three received together (223 px each): each from the right end, the next once the one
        // before has cleared it.
        let three = [(0., 223., false, 0), (233., 223., false, 0), (466., 223., false, 0)];
        let came = arrivals(&three, &[0, 1, 2], 699., 0., None, false);
        assert_eq!(came.iter().map(|(_, a)| a.dx).collect::<Vec<_>>(), [476., 243., 10.]);
        assert!(came[1].1.at >= STAGGER_MS && came[1].1.at > came[0].1.at + APPEAR_MS, "{came:?}");
        assert!(came[2].1.at >= came[1].1.at + STAGGER_MS);
        // Three sent together, in the app's order (the first on the left): the first slides in
        // from the left; the others enter by the one before, where they stay.
        let sent3 = [(30., 223., true, 0), (263., 223., true, 0), (496., 223., true, 0)];
        let came = arrivals(&sent3, &[0, 1, 2], 719., 0., None, false);
        assert_eq!(came.iter().map(|(_, a)| a.dx).collect::<Vec<_>>(), [-30., 0., 0.]);
        // A sent card joining a band whose cards are shown: by them, no slide across them.
        let joined = arrivals(&sent3, &[2], 719., 0., None, false);
        assert_eq!(joined[0].1.dx, 0.);
        // A card on another line enters at its own line's start.
        let two_lines = [(0., 262., true, 0), (0., 262., true, 1)];
        assert_eq!(arrivals(&two_lines, &[1], 262., 0., None, false)[0].1.dx, 0.);
        // The first of a later batch waits its turn after the one still coming in.
        let before = Arrival { at: 500., dx: -400., start: 0., line: 0 };
        let later = arrivals(&[(400., 262., true, 0)], &[0], 662., 600., Some(before), false);
        assert!(later[0].1.at >= 500. + STAGGER_MS, "{later:?}");
    }

    /// Reduced motion: every card that came fades in at once, where it is; none waits its turn
    /// (the last of three stood invisible for seconds before its 200 ms fade).
    #[test]
    fn with_reduced_motion_cards_come_in_together() {
        let three = [(0., 223., false, 0), (233., 223., false, 0), (466., 223., false, 0)];
        let came = arrivals(&three, &[0, 1, 2], 699., 50., Some(Arrival { at: 40., dx: 300., start: 0., line: 0 }), true);
        assert_eq!(came.iter().map(|(_, a)| (a.at, a.dx)).collect::<Vec<_>>(), [(50., 0.); 3]);
        for (_, a) in came {
            assert_eq!(arrival_at(a, 50., true), Some((0., 0.)));
            assert_eq!(arrival_at(a, 250., true), None);
        }
    }

    /// The badge's hole in the mark (point 3 of the review): what shows behind the badge is what
    /// is behind the mark, the card's own ground at that height and the head's light over it,
    /// for a card of any height; the mark itself is whole elsewhere.
    #[test]
    fn the_mark_is_holed_where_its_badge_sits() {
        const SQUARE: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><rect width="24" height="24" fill="{color}"/></svg>"#;
        let svg = holed(SQUARE).replace("{color}", "rgba(10,20,30,1)");
        assert!(std::ptr::eq(holed(SQUARE), holed(SQUARE)), "made once per mark");
        // The 16 px glyph at 4×: a pixel's alpha at a point of the glyph (px).
        let tree = resvg::usvg::Tree::from_str(&svg, &resvg::usvg::Options::default()).unwrap();
        let mut pixmap = resvg::tiny_skia::Pixmap::new(64, 64).unwrap();
        resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(64. / 24., 64. / 24.), &mut pixmap.as_mut());
        let alpha = |x: f32, y: f32| pixmap.pixel((x * 4.) as u32, (y * 4.) as u32).unwrap().alpha();
        // The badge's centre is (16, 15) px of the glyph, its disc 6.5 px round.
        let (_, glyph, badge, _) = mark_places(rect(0., 0., 262., CLOSED));
        assert_eq!((badge.x + BADGE / 2. - glyph.x, badge.y + BADGE / 2. - glyph.y), (16., 15.));
        assert_eq!(HOLE, (16. * 1.5, 15. * 1.5, BADGE / 2. * 1.5));
        for (x, y) in [(13., 13.), (15.5, 14.5), (11., 15.)] {
            assert_eq!(alpha(x, y), 0, "inside the badge at ({x}, {y})");
        }
        for (x, y) in [(4., 4.), (8., 15.), (15., 7.)] {
            assert_eq!(alpha(x, y), 255, "the mark at ({x}, {y})");
        }
        // Every provider's mark and the quiet disc of a chat gone take the hole and still draw.
        for (provider, _) in crate::sidebar::marks::PATHS {
            let svg = holed(crate::sidebar::marks::markup(provider)).replace("{color}", "rgba(10,20,30,1)");
            assert!(svg.contains(r#"mask="url(#cadrega-badge-hole)""#) && resvg::usvg::Tree::from_str(&svg, &resvg::usvg::Options::default()).is_ok(), "{provider}");
        }
        assert!(resvg::usvg::Tree::from_str(&holed(GONE).replace("{color}", "rgba(10,20,30,1)"), &resvg::usvg::Options::default()).is_ok());
    }

    /// Shown in 240 ms where it enters, faded in; then 720 ms to its place; reduced motion fades
    /// it in 200 ms where it is; before its turn it shows nothing.
    #[test]
    fn an_arrival_shows_then_slides() {
        let a = Arrival { at: 1000., dx: -400., start: 0., line: 0 };
        assert_eq!(arrival_at(a, 900., false), Some((0., -400.)));
        let (alpha, dx) = arrival_at(a, 1120., false).unwrap();
        assert!(alpha > 0.8 && alpha < 1. && dx == -400., "{alpha} {dx}");
        let (alpha, dx) = arrival_at(a, 1000. + APPEAR_MS + SLIDE_MS / 2., false).unwrap();
        assert!(alpha == 1. && dx < -50. && dx > -350., "{dx}");
        assert_eq!(arrival_at(a, 1000. + APPEAR_MS + SLIDE_MS, false), None);
        // In place already: only its showing.
        assert_eq!(arrival_at(Arrival { dx: 0., ..a }, 1000. + APPEAR_MS, false), None);
        assert_eq!(arrival_at(a, 1100., true), Some((0.5, 0.)));
        assert_eq!(arrival_at(a, 1200., true), None);
        // `clear_at`: the share of its slide by which a card has gone a share of its way.
        assert_eq!(clear_at(0.), 0.);
        assert_eq!(clear_at(1.), 1.);
        assert!(clear_at(0.5) > 0.4 && clear_at(0.5) < 0.7);
    }

    #[test]
    fn the_cards_markdown_is_v7_s() {
        assert_eq!(GLIMPSE.headings[2], (13., 18., 600, 8., 3.));
        assert_eq!((GLIMPSE.p_margin, OPEN.p_margin), (7., 7.));
        assert_eq!((OPEN.list_margin_bottom, OPEN.list_pad), (8., 18.));
        assert_eq!(OPEN_TEXT, (13., 19.5));
        assert_eq!((GLIMPSE.code.0, OPEN.code.0), (11.5, 11.5));
    }
}

/// Cards laid out by the real work log with GPUI's own text (a test window's), as the list lays
/// them out: their targets, what each press asks, the head's parts and what its hover shows.
#[cfg(test)]
pub(crate) mod layout_tests {
    use super::super::{Action, Data, Extra, Settings, WorkLook, lay_out, press};
    use super::*;
    use crate::timeline::shaper::GpuiShaper;
    use cadrega_core_client::TranscriptView;
    use cadrega_transcript::disclosure::Disclosures;
    use cadrega_transcript::{MessagesRow, TranscriptRow};
    use serde_json::json;

    struct Host;
    impl gpui::Render for Host {
        fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement {
            gpui::div()
        }
    }

    const NOW: f64 = 1_796_860_000_000.;
    const PRA: &str = "PR-A · Catalogo BC UPRENT: giri lunghi";
    const POL: &str = "Policy: che cosa aggiungere nella prossima versione";

    fn chats() -> HashMap<String, Value> {
        [
            ("pra", json!({ "id": "pra", "title": PRA, "provider": "claude" })),
            ("pol", json!({ "id": "pol", "title": "Policy: che cosa aggiungere nella prossima versione", "provider": "codex" })),
            ("ops", json!({ "id": "ops", "title": "Ops", "provider": "grok" })),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect()
    }

    pub(crate) fn item(id: &str, order: u64, direction: &str, peer: &str, kind: &str, text: &str) -> Item {
        item_to(id, order, direction, &[peer], kind, text)
    }

    /// A card's record to several chats.
    pub(crate) fn item_to(id: &str, order: u64, direction: &str, peers: &[&str], kind: &str, text: &str) -> Item {
        serde_json::from_value(json!({ "id": id, "conversationId": "conductor", "runId": "r", "order": order, "seq": order, "kind": "user", "status": "completed",
            "text": "", "title": "", "provider": "claude", "createdAt": NOW - 3_600_000.,
            "botMessage": { "direction": direction, "peers": peers, "text": text, "kind": kind } }))
        .unwrap()
    }

    /// How a band is laid out besides its records: the agents' executions, the motion.
    #[derive(Default)]
    pub(crate) struct Way {
        executions: Vec<cadrega_transcript::Execution>,
        moving: bool,
        reduced: bool,
    }

    /// The band of these records laid out `width` wide in dark Fumé, with what is open in
    /// `disclosures`; frozen (no arrival).
    pub(crate) fn band_of(items: &[Item], direction: Direction, width: f32, disclosures: &mut Disclosures, state: &mut super::super::RowState) -> Out {
        band_with(items, direction, width, disclosures, state, &Way::default())
    }

    /// As `band_of`, the way given.
    pub(crate) fn band_with(items: &[Item], direction: Direction, width: f32, disclosures: &mut Disclosures, state: &mut super::super::RowState, way: &Way) -> Out {
        let mut app = gpui::TestAppContext::single();
        app.update(crate::timeline::fonts::register);
        let (_, cx) = app.add_window_view(|_, _| Host);
        let map: indexmap::IndexMap<String, Item> = items.iter().map(|i| (i.id.clone(), i.clone())).collect();
        let turns = indexmap::IndexMap::new();
        let summaries = HashMap::new();
        let extra = Extra { chats: chats(), ..Extra::default() };
        let data = Data { items: &map, turns: &turns, summaries: &summaries, executions: &way.executions, extra: &extra, tint: None, latest: None };
        let settings = Settings { view: TranscriptView::Reasoning, serves: Default::default(), viewport: 1000., reduced_motion: way.reduced, frozen: !way.moving, activity_at: None, plan_docked: false };
        let look = WorkLook::new(crate::kit::Mode::Dark, &crate::kit::style::StyleDoc::certified_one("fume").unwrap(), None, false);
        let row = TranscriptRow::Messages(MessagesRow { id: "band".into(), run_id: "r".into(), direction, ids: items.iter().map(|i| i.id.clone()).collect() });
        cx.update(|window, _| {
            let mut shaper = GpuiShaper::new(window.text_system().clone());
            lay_out(&row, None, &data, settings, &look, disclosures, state, &mut shaper, width, NOW)
        })
    }

    fn hit_of(out: &Out, pick: impl Fn(&HitKind) -> bool) -> Option<usize> {
        out.hits.iter().position(|h| pick(&h.kind))
    }

    fn texts_saying<'o>(out: &'o Out, words: &str) -> Vec<(usize, &'o Op)> {
        out.ops.iter().enumerate().filter_map(|(i, op)| match &op.paint {
            Paint::Text { index, .. } if out.texts[*index].para.text == words => Some((i, op)),
            _ => None,
        }).collect()
    }

    fn look() -> WorkLook {
        WorkLook::new(crate::kit::Mode::Dark, &crate::kit::style::StyleDoc::certified_one("fume").unwrap(), None, false)
    }

    /// A sent card to a chat this timeline has: the head (its light's box) opens that chat, the
    /// sheet extends it and, extended, reduces it; Tab reaches the head, then the sheet.
    #[test]
    fn a_card_s_head_opens_its_chat_and_its_sheet_extends_it() {
        let items = [item("m1", 1, "out", "pra", "task", "Accorcia i giri del catalogo BC.\n\nCarica le righe a blocchi da 500.")];
        let mut disclosures = Disclosures::default();
        let mut state = super::super::RowState::default();
        let out = band_of(&items, Direction::Out, 760., &mut disclosures, &mut state);
        // One card at the right end of the 728 px band: 262 by 162.
        let card = out.blocks.iter().find(|b| b.role == "message-card.out").expect("the card").rect;
        assert_eq!((card.x, card.w, card.h), (16. + 728. - 262., 262., CLOSED));
        let head = hit_of(&out, |k| matches!(k, HitKind::CardHead { .. })).expect("a head to press");
        let sheet = hit_of(&out, |k| matches!(k, HitKind::Card { .. })).expect("a sheet to press");
        assert_eq!(out.hits[head].rect, light_rect(card));
        assert_eq!(out.hits[sheet].rect, sheet_rect(card));
        assert!(out.hits[head].hand && out.hits[sheet].hand);
        let HitKind::CardHead { peers, label, help, .. } = &out.hits[head].kind else { unreachable!() };
        assert_eq!((peers.as_slice(), label.as_str()), (&["pra".to_string()][..], format!("Apri la chat {PRA}").as_str()));
        assert!(help.starts_with(&format!("Inviato a {PRA}, inviato · ")), "{help}");
        assert!(matches!(&out.hits[sheet].kind, HitKind::Card { open: false, label: Some(l), .. } if l == "Estendi il messaggio"));
        // The menu's box is the card's (where it opens from the keyboard and VoiceOver); the
        // pointer never finds it: over the card's padding there is nothing to press.
        let menu = hit_of(&out, |k| matches!(k, HitKind::CardMenu { .. })).unwrap();
        assert_eq!((out.hits[menu].rect, out.hits[menu].hand), (card, false));
        assert_eq!(super::super::hit_at(&out, card.x + 3., card.y + card.h - 3.), None);
        assert_eq!(super::super::hit_at(&out, card.x + 40., card.y + 60.), Some(sheet));
        assert_eq!(out.focus_order(), [head, sheet], "Tab: the head, then the sheet");
        // The head: the chat, beside this one.
        assert_eq!(press(&out, head, &mut disclosures, &mut state), Some(Action::CardGo { item: "m1".into(), peer: "pra".into() }));
        // The sheet: extended, on a line of its own, the sheet now reduces it.
        assert_eq!(press(&out, sheet, &mut disclosures, &mut state), Some(Action::Relayout));
        let open = band_of(&items, Direction::Out, 760., &mut disclosures, &mut state);
        let sheet = hit_of(&open, |k| matches!(k, HitKind::Card { .. })).unwrap();
        assert!(matches!(&open.hits[sheet].kind, HitKind::Card { open: true, label: Some(l), .. } if l == "Riduci il messaggio"));
        let card = open.blocks.iter().find(|b| b.role == "message-card.out").unwrap().rect;
        assert_eq!(card.w, open_width(728.) as f32);
        // Its chevron points up, 7 px over the sheet's end, in the 28 px kept for it.
        let chevron = open.ops.iter().find_map(|op| match &op.paint {
            Paint::Svg { rect, markup, .. } if *markup == CHEVRON_UP => Some((*rect, op.vis)),
            _ => None,
        }).expect("⌃");
        let s = sheet_rect(card);
        assert_eq!(chevron.0.y + CHEVRON + CHEVRON_FOOT, s.y + s.h);
        assert_eq!(chevron.1, Vis::Nudge(sheet, 0, 5));
        assert_eq!(press(&open, sheet, &mut disclosures, &mut state), Some(Action::Relayout));
        assert!(!disclosures.resolve("card:m1", &[], false));
    }

    /// v7's head 5 with «Provider a colori»: the provider's mark in its colour (the sidebar's
    /// road), the badge `↗` on a sent card, `↙` on a received one, on the card's own ground, in the
    /// name's ink; under the pointer the row lights, the name takes the title's ink, the state
    /// gives way to «Apri la chat ↗», the sheet lightens and shows `⌄`.
    #[test]
    fn the_head_wears_the_provider_s_mark_and_the_hover_says_what_a_press_does() {
        let look = look();
        let cards = &look.cards;
        for (direction, peer, provider, badge) in [(Direction::Out, "pra", "claude", BADGE_SENT), (Direction::In, "pol", "codex", BADGE_RECEIVED)] {
            let dir = if direction == Direction::Out { "out" } else { "in" };
            let items = [item("m1", 1, dir, peer, "answer", "Ho fatto i punti 1, 2, 3 e 5.\n\nIl punto 4 è rimasto fuori.")];
            let out = band_of(&items, direction, 760., &mut Disclosures::default(), &mut Default::default());
            let card = out.blocks.iter().find(|b| b.role.starts_with("message-card")).unwrap().rect;
            let (_, glyph, _, arrow) = mark_places(card);
            let head = hit_of(&out, |k| matches!(k, HitKind::CardHead { .. })).unwrap();
            let sheet = hit_of(&out, |k| matches!(k, HitKind::Card { .. })).unwrap();
            let svg = |markup: &str| out.ops.iter().find_map(|op| match &op.paint {
                Paint::Svg { rect, markup: m, color } if *m == markup => Some((*rect, *color)),
                _ => None,
            });
            let tint = crate::sidebar::marks::tint(provider, cards.title, false);
            assert_eq!(svg(holed(crate::sidebar::marks::markup(provider))), Some((glyph, tint)), "{provider}'s mark in its colour, holed for its badge");
            assert_eq!(svg(badge), Some((arrow, cards.name)), "{dir}: its arrow");
            // The light: 3 px past the head, 4 above and below, the title's ink at 7 %.
            let light = out.ops.iter().find(|op| matches!(&op.paint, Paint::Quad { rect, fill, radius, .. } if *rect == light_rect(card) && *fill == cards.light && *radius == LIGHT_RADIUS));
            assert_eq!(light.map(|op| op.vis), Some(Vis::Hover(head)));
            // The name in the title's ink under the pointer; the state gives way, «Apri la chat ↗» comes.
            let title = chats()[peer]["title"].as_str().unwrap().to_string();
            let name = out.ops.iter().find_map(|op| match &op.paint {
                Paint::Text { index, hover, .. } if title.starts_with(out.texts[*index].para.text.trim_end_matches('…')) => Some(hover.as_ref().map(|h| (h.hit, h.ink))),
                _ => None,
            });
            assert_eq!(name, Some(Some((head, cards.title))));
            let state = out.ops.iter().find(|op| matches!(&op.paint, Paint::Text { index, .. } if out.texts[*index].para.text.starts_with("Risposta")));
            assert_eq!(state.map(|op| op.vis), Some(Vis::NotHover(head)));
            let go = texts_saying(&out, "Apri la chat");
            assert_eq!(go.iter().map(|(_, op)| op.vis).collect::<Vec<_>>(), [Vis::Nudge(head, 5, 0)]);
            assert_eq!(svg(EXT).map(|(r, c)| (r.w, c)), Some((GO_ICON, cards.title)));
            // The sheet: lit at 4 %, its fade taller, `⌄` at its foot.
            assert!(out.ops.iter().any(|op| op.vis == Vis::Hover(sheet) && matches!(&op.paint, Paint::Quad { rect, fill, .. } if *rect == sheet_rect(card) && *fill == cards.sheet_light)));
            assert!(out.ops.iter().any(|op| op.vis == Vis::Hover(sheet) && matches!(&op.paint, Paint::Gradient { rect, .. } if rect.h == FADE_HOVER)));
            assert!(out.ops.iter().any(|op| op.vis == Vis::NotHover(sheet) && matches!(&op.paint, Paint::Gradient { rect, .. } if rect.h == FADE)));
            assert_eq!(svg(CHEVRON_DOWN).map(|(r, _)| r.y + CHEVRON + CHEVRON_FOOT), Some(sheet_rect(card).y + SHEET));
        }
    }

    /// A card whose chat this timeline does not have (gone, or another Computer's): no head to
    /// press, no «Apri la chat», no light; its sheet still extends it.
    #[test]
    fn a_card_without_its_chat_has_no_head_target() {
        let items = [item("m1", 1, "out", "elsewhere", "task", "Un compito per una chat che qui non c'è.")];
        let out = band_of(&items, Direction::Out, 760., &mut Disclosures::default(), &mut Default::default());
        assert!(hit_of(&out, |k| matches!(k, HitKind::CardHead { .. } | HitKind::CardGo { .. })).is_none());
        assert!(texts_saying(&out, "Apri la chat").is_empty() && texts_saying(&out, "Apri").is_empty());
        assert!(out.ops.iter().all(|op| !matches!(op.vis, Vis::NotHover(_) | Vis::Nudge(..)) || matches!(&op.paint, Paint::Gradient { .. } | Paint::Svg { .. })), "nothing of the head waits for a hover");
        let sheet = hit_of(&out, |k| matches!(k, HitKind::Card { .. })).unwrap();
        assert_eq!(out.focus_order(), [sheet]);
    }

    /// A narrow card (three in a 260 px row, 228 px each): the long name is cut with «…», the
    /// counter and then the time give way, and the hover says «Apri ↗».
    #[test]
    fn a_narrow_card_cuts_the_name_and_says_apri() {
        let items: Vec<Item> = (1..=3).map(|n| item(&format!("m{n}"), n, "in", "pra", "answer", "Fatto.")).collect();
        let out = band_of(&items, Direction::In, 260., &mut Disclosures::default(), &mut Default::default());
        let cards: Vec<Rect> = out.blocks.iter().filter(|b| b.role == "message-card").map(|b| b.rect).collect();
        assert_eq!(cards.iter().map(|r| r.w).collect::<Vec<_>>(), [228.; 3]);
        assert_eq!(texts_saying(&out, "Apri").len(), 3, "«Apri ↗» on each");
        assert!(texts_saying(&out, "Apri la chat").is_empty());
        // The name is cut where it ends, «…» after it; no time, no counter.
        let cut = out.ops.iter().filter(|op| matches!(&op.paint, Paint::Text { index, cut: Some(_), .. } if PRA.starts_with(out.texts[*index].para.text.as_str()) || out.texts[*index].para.text.starts_with("PR-A"))).count();
        assert_eq!(cut, 3, "each name cut");
        assert_eq!(texts_saying(&out, "Risposta").len(), 3, "the kind alone");
        assert!(texts_saying(&out, "1/3").is_empty());
        // At 262 px the long name takes the counter's room, and keeps the time.
        let wide = band_of(&items, Direction::In, 1100., &mut Disclosures::default(), &mut Default::default());
        assert_eq!(wide.blocks.iter().filter(|b| b.role == "message-card").map(|b| b.rect.w).collect::<Vec<_>>(), [262.; 3]);
        assert_eq!(texts_saying(&wide, "Apri la chat").len(), 3);
        assert!(texts_saying(&wide, "1/3").is_empty());
        let timed = wide.ops.iter().filter(|op| matches!(&op.paint, Paint::Text { index, .. } if wide.texts[*index].para.text.starts_with("Risposta · "))).count();
        assert_eq!(timed, 3);
        // A short name keeps the counter too, in its pill, the head's ink at 16 % under it.
        let short: Vec<Item> = (1..=3).map(|n| item(&format!("m{n}"), n, "in", "ops", "note", "Fatto.")).collect();
        let kept = band_of(&short, Direction::In, 1100., &mut Disclosures::default(), &mut Default::default());
        let head = hit_of(&kept, |k| matches!(k, HitKind::CardHead { .. })).unwrap();
        let count = texts_saying(&kept, "1/3");
        assert_eq!(count.iter().map(|(_, op)| op.vis).collect::<Vec<_>>(), [Vis::NotHover(head)]);
        let ink = look().cards.head;
        assert!(kept.ops.iter().any(|op| matches!(&op.paint, Paint::Quad { fill, .. } if *fill == Hsla { a: ink.a * 0.16, ..ink })));
    }

    /// Where an op paints, for what lies over a point.
    fn op_rect(out: &Out, op: &Op) -> Option<Rect> {
        match &op.paint {
            Paint::Surface { rect, .. } | Paint::Quad { rect, .. } | Paint::Gradient { rect, .. } | Paint::Svg { rect, .. } | Paint::Picture { rect, .. } | Paint::Icon { rect, .. } => Some(*rect),
            Paint::Text { index, .. } => out.texts.get(*index).map(|t| rect(t.x, t.y, t.width.max(t.para.max_width), t.para.height)),
            _ => None,
        }
    }

    /// Point 3 of the review: behind the badge, on a closed card and on an extended one (whose
    /// frame's gradient is spread over 600 px and more), only the card's own frame and the head's
    /// light over it (in the hover's own fade): no disc of a colour sampled for another height.
    /// The mark is holed there; the arrow is drawn over them.
    #[test]
    fn behind_the_badge_is_the_card_s_own_ground_closed_or_extended() {
        let long = format!("Il rapporto.\n\n{}", "Una riga di testo che continua a lungo. ".repeat(60));
        let items = [item("m1", 1, "out", "pra", "task", &long)];
        let mut disclosures = Disclosures::default();
        let mut state = super::super::RowState::default();
        let cards = look().cards;
        for open in [false, true] {
            if open {
                disclosures.toggle("card:m1", &[], false);
            }
            let out = band_of(&items, Direction::Out, 760., &mut disclosures, &mut state);
            let card = out.blocks.iter().find(|b| b.role == "message-card.out").unwrap().rect;
            assert_eq!(card.h > 400., open, "{open}: {card:?}");
            // A point of the badge's disc over the mark's corner (where the old disc hid the mark).
            let (_, glyph, badge, _) = mark_places(card);
            let (x, y) = (badge.x + 3., badge.y + 3.);
            assert!(x < glyph.x + glyph.w && y < glyph.y + glyph.h && (x - badge.x - BADGE / 2.).hypot(y - badge.y - BADGE / 2.) < BADGE / 2.);
            let head = hit_of(&out, |k| matches!(k, HitKind::CardHead { .. })).unwrap();
            let over: Vec<&Op> = out.ops.iter().filter(|op| op_rect(&out, op).is_some_and(|r| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)).collect();
            let kinds: Vec<&str> = over
                .iter()
                .map(|op| match &op.paint {
                    Paint::Surface { rect, .. } if *rect == card => "frame",
                    Paint::Quad { fill, .. } if *fill == cards.light && op.vis == Vis::Hover(head) => "light",
                    Paint::Svg { markup, .. } if *markup == holed(crate::sidebar::marks::markup("claude")) => "holed mark",
                    Paint::Svg { markup, color, .. } if *markup == BADGE_SENT && *color == cards.name => "arrow",
                    other => panic!("{open}: {other:?} over the badge"),
                })
                .collect();
            assert_eq!(kinds, ["frame", "light", "holed mark", "arrow"], "{open}");
        }
    }

    /// Point 2 of the review: a card sent to several chats opens a choice of those here (a press
    /// on its head is its menu, at the head; its hover says «Apri ↗», its reader hears a choice);
    /// the first gone and the second here, it opens the second, named alone.
    #[test]
    fn a_card_to_several_chats_offers_a_choice_of_those_here() {
        let mut disclosures = Disclosures::default();
        let mut state = super::super::RowState::default();
        let both = [item_to("m1", 1, "out", &["pra", "pol"], "task", "A due chat.")];
        let out = band_of(&both, Direction::Out, 760., &mut disclosures, &mut state);
        let head = hit_of(&out, |k| matches!(k, HitKind::CardHead { .. })).unwrap();
        let HitKind::CardHead { peers, label, .. } = &out.hits[head].kind else { unreachable!() };
        assert_eq!(peers, &["pra", "pol"]);
        assert_eq!(label, &format!("Scegli quale chat aprire: {PRA} e {POL}"));
        assert_eq!(press(&out, head, &mut disclosures, &mut state), Some(Action::CardMenu { item: "m1".into(), open: false, hit: head }));
        assert_eq!(texts_saying(&out, "Apri").len(), 1);
        assert!(texts_saying(&out, "Apri la chat").is_empty(), "no one chat promised");
        // VoiceOver's acts: «Vai a …» for each chat here, then the copy.
        let acts: Vec<(String, Option<String>)> = out.hits.iter().filter_map(|h| match &h.kind {
            HitKind::CardAction { label, go, .. } => Some((label.clone(), go.clone())),
            _ => None,
        }).collect();
        assert_eq!(acts, [(format!("Vai a {PRA}"), Some("pra".to_string())), (format!("Vai a {POL}"), Some("pol".to_string())), ("Copia il messaggio".to_string(), None)]);
        // The first gone, the second here: the second, directly.
        let second = [item_to("m2", 1, "out", &["elsewhere", "pol"], "task", "A una chat andata e a una qui.")];
        let out = band_of(&second, Direction::Out, 760., &mut disclosures, &mut state);
        let head = hit_of(&out, |k| matches!(k, HitKind::CardHead { .. })).expect("a head for the chat that is here");
        let HitKind::CardHead { peers, label, .. } = &out.hits[head].kind else { unreachable!() };
        assert_eq!((peers.as_slice(), label.as_str()), (&["pol".to_string()][..], format!("Apri la chat {POL}").as_str()));
        assert_eq!(press(&out, head, &mut disclosures, &mut state), Some(Action::CardGo { item: "m2".into(), peer: "pol".into() }));
        assert_eq!(texts_saying(&out, "Apri la chat").len(), 1);
    }

    /// Point 4 of the review: a received «Nota · 03:21» from a chat with a long name: at rest the
    /// name runs to the note (past where «Apri la chat ↗» will stand); under the pointer it is cut
    /// with its «…» 6 px before them, never under them. Without a target nothing changes.
    #[test]
    fn under_the_pointer_the_name_ends_before_apri_la_chat() {
        let items = [item("m1", 1, "in", "pol", "note", "Due segnalazioni sono doppioni.")];
        let out = band_of(&items, Direction::In, 760., &mut Disclosures::default(), &mut Default::default());
        let (_, go) = texts_saying(&out, "Apri la chat")[0];
        let Paint::Text { index: go_text, .. } = &go.paint else { unreachable!() };
        let go_x = out.texts[*go_text].x;
        let (t, rest, hover) = out.ops.iter().find_map(|op| match &op.paint {
            Paint::Text { index, cut, hover: Some(h), .. } => Some((&out.texts[*index], cut.clone(), h.clone())),
            _ => None,
        }).expect("the name, with its hover");
        assert!(POL.starts_with(&t.para.text) || t.para.text == POL);
        let end = |c: &Option<Cut>| c.as_ref().map_or(t.x + t.width, |(_, x, dots)| t.x + x + dots.max_width);
        assert!(end(&rest) > go_x - PART_GAP, "at rest the name runs past where the words will stand: {} vs {go_x}", end(&rest));
        assert!(hover.cut.is_some(), "cut under the pointer");
        assert!(end(&hover.cut) <= go_x - PART_GAP + 0.5, "under the pointer the name ends at {}, the words start at {go_x}", end(&hover.cut));
        // A card with no chat here: no hover, no cut.
        let gone = [item("m2", 1, "in", "elsewhere", "note", "Da una chat andata.")];
        let out = band_of(&gone, Direction::In, 760., &mut Disclosures::default(), &mut Default::default());
        assert!(out.ops.iter().all(|op| !matches!(&op.paint, Paint::Text { hover: Some(_), .. })));
    }

    /// Point 5 of the review: a delegation whose chat this list does not hold yet: its head is no
    /// target, but it still says what its chat is doing, on the head's place.
    #[test]
    fn a_head_with_no_chat_here_still_says_what_its_chat_is_doing() {
        let mut it = item("m1", 1, "out", "elsewhere", "task", "Un compito.");
        it.activity = Some(serde_json::from_value(json!({ "kind": "agent", "chat": { "id": "elsewhere", "title": "Altrove", "provider": "claude", "state": "running" } })).unwrap());
        let execution: cadrega_transcript::Execution = serde_json::from_value(json!({ "id": "elsewhere", "kind": "agent", "status": "running", "chat": { "id": "elsewhere", "state": "running", "doing": "Leggo i file" } })).unwrap();
        let mut disclosures = Disclosures::default();
        let mut state = super::super::RowState::default();
        let out = band_with(&[it], Direction::Out, 760., &mut disclosures, &mut state, &Way { executions: vec![execution], ..Way::default() });
        let card = out.blocks.iter().find(|b| b.role == "message-card.out").unwrap().rect;
        let head = hit_of(&out, |k| matches!(k, HitKind::CardHead { .. })).expect("the tip's place");
        let hit = &out.hits[head];
        assert!(matches!(&hit.kind, HitKind::CardHead { peers, tip: Some(tip), .. } if peers.is_empty() && tip == "Leggo i file"), "{:?}", hit.kind);
        assert_eq!((hit.rect, hit.hand, hit.focus.is_none()), (light_rect(card), false, true));
        assert_eq!(press(&out, head, &mut disclosures, &mut state), None);
        assert!(texts_saying(&out, "Apri la chat").is_empty() && texts_saying(&out, "Apri").is_empty());
    }

    /// Point 6 of the review: cards that have just come, one after another: while one waits its
    /// turn (nothing of it shown) it takes no press, no pointer and no focus; with reduced motion
    /// none waits and the hover's words and chevron show without sliding.
    #[test]
    fn a_card_waiting_its_turn_takes_no_press_and_reduced_motion_slides_nothing() {
        let fresh: Vec<Item> = (1..=3).map(|n| {
            let mut i = item(&format!("m{n}"), n, "in", "pra", "answer", "Fatto.");
            i.created_at = Some(NOW - 100.);
            i
        }).collect();
        let heads = |out: &Out| -> Vec<(String, f32, bool, bool)> {
            out.hits.iter().filter_map(|h| match &h.kind {
                HitKind::CardHead { item, .. } | HitKind::Card { item, .. } => Some((item.clone(), h.rect.w, h.hand, h.focus.is_some())),
                _ => None,
            }).collect()
        };
        let moving = Way { moving: true, ..Way::default() };
        let out = band_with(&fresh, Direction::In, 760., &mut Disclosures::default(), &mut Default::default(), &moving);
        for (item, w, hand, focus) in heads(&out) {
            let live = item == "m1";
            assert_eq!((w > 0., hand, focus), (live, live, live), "{item}");
        }
        assert_eq!(out.focus_order().len(), 2, "only the first card's head and sheet");
        assert!(out.hits.iter().all(|h| !matches!(&h.kind, HitKind::CardMenu { item, .. } if item != "m1") || h.rect.w == 0.));
        // Reduced motion: all three at once, their hover pieces where they are.
        let still = Way { moving: true, reduced: true, ..Way::default() };
        let out = band_with(&fresh, Direction::In, 760., &mut Disclosures::default(), &mut Default::default(), &still);
        assert!(heads(&out).iter().all(|(_, w, hand, focus)| *w > 0. && *hand && *focus));
        assert!(out.ops.iter().all(|op| !matches!(op.vis, Vis::Nudge(..))), "nothing slides under the pointer");
        let head = hit_of(&out, |k| matches!(k, HitKind::CardHead { .. })).unwrap();
        assert_eq!(texts_saying(&out, "Apri").first().map(|(_, op)| op.vis), Some(Vis::Hover(head)));
    }
}
