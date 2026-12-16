//! The row over a browser tab's page (browser.css `.browser-navigation`, BrowserView.tsx,
//! BrowserAddress.tsx), natively: a pill with back, forward and reload (its arrow turning
//! while the page loads), the address, the downloads' pill and the round "⋯" with the
//! browser's menu. What the row shows comes from `surface.page`; what it does goes to the
//! browser host as `browser.action`.
//!
//! The address is the shell's text field (textfield.rs). At rest it shows the page's host,
//! centred, or the placeholder when there is no page; a click puts the whole address in it,
//! selected, and lists the pages most gone to; typing lists what matches, the best completed
//! inline (omnibox.rs); Enter goes there (a URL as it is, a host with https added, anything else
//! a search), Escape closes the list, then puts the page's address back. On Cadrega's own page
//! for a failed load the field keeps what was typed and says the failure at its right.
use super::menu::{Anchor, Row};
use super::omnibox::{Effect, Hands, Key, OmniRow, Omnibox, Suggestions};
use crate::kit::Theme;
use crate::kit::assets::icon;
use crate::kit::css::Paint;
use crate::kit::elements::paint_surface;
use crate::kit::theme::Surface;
use crate::kit::text::{Type, Typeset};
use crate::layout::Regions;
use crate::model::Panel;
use crate::protocol::{Held, PageFailure, ToHelper};
use crate::shell::{Shell, tab_surface};
use crate::textfield::{FieldEvent, FieldStyle, TextField};
use gpui::{
    AnyElement, App, Context, Entity, Focusable, Hsla, IntoElement, MouseButton, ParentElement, SharedString, Styled, Transformation, Window, canvas, div,
    percentage, prelude::*, px, svg,
};
use std::collections::HashMap;
use std::time::Instant;

/// The row is a bar of the system's one scale: 52 high, every control in it 36. The arrows'
/// capsule and the address are 36 high (corners of 18); the downloads and "⋯" are circles of 36,
/// one size for both axes. Inside a capsule a target is a circle of 28, 4 from the capsule's
/// edge, so the two curves are concentric by construction: 18 = 14 + 4 (R = r + pad).
/// Its insets and gaps: Codex's 22 and 14, or 12 and 8 in a panel 600 points wide or less (the
/// stylesheet's container query).
pub const NAV: f32 = 52.;
const PILL: f32 = 36.;
const PAD: f32 = 4.;
const BUTTON: f32 = PILL - 2. * PAD;
const ROUND: f32 = PILL;
/// A glyph of the row, in a target of 28.
const GLYPH: f32 = 16.;
/// The full view's address: over the page's column, 877 at most.
const ADDRESS_MAX: f32 = 877.;
/// The address's words stand this far in from its capsule's ends.
const ADDRESS_PAD: f32 = 14.;
fn placeholder_text() -> &'static str { cadrega_i18n::t("shell.panel.searchOrEnterAURL") }

/// What a browser tab's page says of itself, for its row.
#[derive(Clone, Debug, Default)]
pub struct PageInfo {
    pub title: String,
    pub url: String,
    pub back: bool,
    pub forward: bool,
    pub loading: bool,
    /// Its favicon, decoded once (the tab's glyph), with the data URL it came from.
    pub favicon: Option<Favicon>,
    /// An agent's turn drives it.
    pub controlled: bool,
    /// The person holds it for a moment: the row says so, with «Tienila».
    pub held: Option<crate::protocol::Held>,
    /// The person took it: «⋯ → Restituisci all'agente» gives it back.
    pub taken_over: bool,
    /// The person put it in the picture-in-picture («Mostra nel Picture-in-Picture»).
    pub pinned: bool,
    /// A video plays in it: «Video in PiP».
    pub video: bool,
    /// A word for the person about their command on the page, for a few seconds: said where the
    /// hold is said («Il video non c'è più»).
    pub notice: Option<String>,
    /// The page did not load: Cadrega's own page is in the tab.
    pub failure: Option<PageFailure>,
}

/// A page's favicon: the data URL it came as, and the picture made of it.
#[derive(Clone)]
pub struct Favicon {
    pub url: String,
    pub source: gpui::ImageSource,
}

impl std::fmt::Debug for Favicon {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Favicon({} bytes)", self.url.len())
    }
}

impl PageInfo {
    /// A favicon's data URL as a picture GPUI draws: an SVG as it is, any other (ICO, PNG,
    /// JPEG, GIF, WebP, BMP) decoded here, as GPUI reads no ICO.
    pub fn favicon_image(url: &str) -> Option<gpui::ImageSource> {
        use base64::Engine;
        let (head, data) = url.strip_prefix("data:")?.split_once(',')?;
        let bytes = if head.ends_with(";base64") { base64::engine::general_purpose::STANDARD.decode(data).ok()? } else { data.as_bytes().to_vec() };
        if head.starts_with("image/svg") {
            // Drawn here: GPUI's own SVG images keep tiny-skia's RGBA where its pictures are BGRA, so
            // a blue icon came out orange (seen 2026-11-17 on the address field's list).
            return svg_picture(&bytes, 64).map(|frame| gpui::ImageSource::Render(std::sync::Arc::new(gpui::RenderImage::new(smallvec::smallvec![frame]))));
        }
        // The largest of an icon's sizes, as `image` picks it; straight BGRA, as GPUI's images are.
        let mut pixels = image::load_from_memory(&bytes).ok()?.into_rgba8();
        for px in pixels.chunks_exact_mut(4) {
            px.swap(0, 2);
        }
        Some(gpui::ImageSource::Render(std::sync::Arc::new(gpui::RenderImage::new(smallvec::smallvec![image::Frame::new(pixels)]))))
    }
}

/// An SVG at `side` points on its longer edge, as one of GPUI's pictures: straight (not
/// premultiplied) BGRA.
fn svg_picture(bytes: &[u8], side: u32) -> Option<image::Frame> {
    let tree = resvg::usvg::Tree::from_data(bytes, &resvg::usvg::Options::default()).ok()?;
    let size = tree.size();
    let k = side as f32 / size.width().max(size.height()).max(1.);
    let (w, h) = ((size.width() * k).ceil().max(1.) as u32, (size.height() * k).ceil().max(1.) as u32);
    let mut pixmap = resvg::tiny_skia::Pixmap::new(w, h)?;
    resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(k, k), &mut pixmap.as_mut());
    let mut bgra = Vec::with_capacity((w * h * 4) as usize);
    for p in pixmap.pixels() {
        let c = p.demultiply();
        bgra.extend_from_slice(&[c.blue(), c.green(), c.red(), c.alpha()]);
    }
    Some(image::Frame::new(image::RgbaImage::from_raw(w, h, bgra)?))
}

#[derive(Default)]
pub struct BrowserState {
    /// The address of the browser tab in front, as a native field.
    address: Option<Entity<TextField>>,
    /// The page whose address the field shows.
    address_of: Option<String>,
    /// The colours the field was made in: made again when the theme changes.
    address_ink: Option<[Hsla; 3]>,
    /// Each page's zoom, as the menu last set it.
    zoom: HashMap<String, f32>,
    /// Since when the page in front has been loading, for its turning arrow.
    loading_since: Option<Instant>,
    /// When the held page's countdown next changes its number: the row is drawn again then.
    held_tick: Option<Instant>,
    /// New tabs whose row is opening their first page, at that address, until the core says
    /// the tab has it.
    opening: HashMap<String, String>,
    /// Pages a tab's closing asked the browser to close: never opened again for a tab the
    /// core still names while its close is on the way (`ensure_tab` would bring them back).
    closing: std::collections::HashSet<String>,
    /// The tabs said once, in the log, to be pages of the other Computer's browser.
    away_said: std::collections::HashSet<String>,
    /// The field's suggestions: what was typed, the completion, the list (omnibox.rs).
    pub(crate) omni: Omnibox,
    /// The questions asked of the helper, numbered.
    seq: u64,
    /// Where the address is, in the window's points, as last laid out: the list hangs under it.
    address_box: std::rc::Rc<std::cell::Cell<Option<[f32; 4]>>>,
}

impl BrowserState {
    pub(crate) fn opening(&self, tab: &str) -> Option<&str> {
        self.opening.get(tab).map(String::as_str)
    }

    /// The core says the tab has its page: the row no longer holds it.
    pub(crate) fn opened(&mut self, tab: &str) {
        self.opening.remove(tab);
    }

    pub(crate) fn close(&mut self, page: String) {
        self.closing.insert(page);
    }

    /// Whether a tab is said now, for the first time this run, to be a page of the other
    /// Computer's browser: one line a tab in the window's log, for who reads it after.
    pub(crate) fn say_away(&mut self, tab: &str) -> bool {
        self.away_said.insert(tab.to_string())
    }

    pub(crate) fn closing(&self, page: &str) -> bool {
        self.closing.contains(page)
    }

    /// The pages no tab of the core's names any more: their close is done.
    pub(crate) fn closed(&mut self, named: &std::collections::HashSet<String>) {
        self.closing.retain(|page| named.contains(page));
    }

    /// The close alone, said to this Mac's browser for the page a tab has (shell.rs `page_of`:
    /// the one the workspace names, or the one its row is opening): the page closed. None in a
    /// window on another Computer (`away`): the page is not this Mac's to close.
    pub(crate) fn send_page_close(&self, helper: &crate::helper::Helper, tab: &cadrega_core_client::WorkspaceTab, away: bool) -> Option<String> {
        let (page, _) = crate::shell::page_of(tab, self.opening(&tab.id), away)?;
        helper.send(&ToHelper::BrowserAction { tab_id: page.clone(), action: serde_json::json!({ "action": "close" }) });
        Some(page)
    }

    /// A tab's page closed with its tab, and not opened again while its close is on the way.
    pub(crate) fn close_page(&mut self, helper: &crate::helper::Helper, tab: &cadrega_core_client::WorkspaceTab, away: bool) {
        if let Some(page) = self.send_page_close(helper, tab, away) {
            self.close(page);
        }
    }

    /// The address field has the keys: the person is in the browser's row (find.rs: its ⌘F is
    /// not the chat's then).
    pub(crate) fn address_focused(&self, window: &gpui::Window, cx: &gpui::App) -> bool {
        self.address.as_ref().is_some_and(|field| field.read(cx).focus_handle(cx).is_focused(window))
    }

    /// The row begins to open a new tab's first page at an address (`Given::Open`).
    pub(crate) fn open_at(&mut self, tab: String, url: String) {
        self.opening.insert(tab, url);
    }

    /// What the row remembers of its tabs: the addresses being opened, the pages closing.
    #[cfg(test)]
    pub(crate) fn remembered(&self) -> (std::collections::BTreeMap<String, String>, std::collections::BTreeSet<String>) {
        (self.opening.clone().into_iter().collect(), self.closing.iter().cloned().collect())
    }
}

/// Every command the browser's row, its address field and its «⋯» menu give to this Mac's
/// browser: its pages (through the helper) and its own data (history, downloads, passwords,
/// site data). The one list of them: a command is given through `Shell::browser_command` and
/// nowhere else (the tests read the sources for it), and each says here what it is on a tab
/// whose page lives in the browser of the Computer this window is on (`Command::away`).
///
/// Not commands of this list: what only the window or the workspace does (opening the «⋯» menu,
/// writing in the field, choosing, moving or closing a tab: the workspace's operations), and the
/// menu's rows that nothing does yet («Trova nella pagina», the device bar, «Fai uno screenshot»,
/// «Importa cookie e password…», «Gestore password», «Impostazioni browser»: always dimmed). The
/// native shell has no «Apri nel browser predefinito» and no developer tools for a tab.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Command {
    Reload,
    Back,
    Forward,
    /// To an address: the page's, or a new tab's first page opened under the tab's own id.
    Navigate { url: String, typed: Option<String> },
    /// «Tienila» and «Restituisci all'agente» (docs/browser.md, «Cursore dell'agente e takeover»).
    Keep,
    HandBack,
    Print,
    /// «Mostra nel Picture-in-Picture», or taken out of it.
    Pip(bool),
    VideoPip,
    Zoom(f32),
    FillPassword,
    SavePassword,
    ForgetPasswords,
    /// The field's text as it is typed: suggestions from this Mac's browsing history.
    Suggest { text: String, held: bool, seq: u64 },
    /// A page, or a past search, forgotten from that history.
    Forget { url: Option<String>, query: Option<String> },
    /// «Cancella cronologia di navigazione».
    ClearHistory,
    /// «Download», «Cronologia», «Cancella dati di navigazione»: this Mac's browser's own panels.
    Panel(&'static str),
}

/// What a command is on a tab whose page lives in another Computer's browser.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Away {
    /// Not given: it would act on this Mac's browser, which does not hold that page, or on this
    /// Mac's browsing data, which is not that page's. Why, in words.
    Off(&'static str),
}

impl Command {
    /// The rule (docs/connect.md, «Le schede del browser di un Computer»): on a tab that lives on
    /// the other Computer, no command of the browser's panel acts on this Mac's browser. No
    /// wildcard here: a command added to the list is declared, or the shell does not build.
    pub(crate) fn away(&self) -> Away {
        const PAGE: Away = Away::Off("the page is in the other Computer's browser: this Mac's has none to act on");
        const DATA: Away = Away::Off("this Mac's history, downloads, passwords and site data are not that page's");
        match self {
            Command::Reload | Command::Back | Command::Forward | Command::Navigate { .. } => PAGE,
            Command::Keep | Command::HandBack => PAGE,
            Command::Print | Command::Pip(_) | Command::VideoPip | Command::Zoom(_) => PAGE,
            Command::FillPassword | Command::SavePassword | Command::ForgetPasswords => DATA,
            Command::Suggest { .. } | Command::Forget { .. } | Command::ClearHistory | Command::Panel(_) => DATA,
        }
    }

    /// As the browser host takes it (`browser.action`), for those that are a page's.
    fn action(&self) -> Option<serde_json::Value> {
        use serde_json::json;
        Some(match self {
            Command::Reload => json!({ "action": "reload" }),
            Command::Back => json!({ "action": "back" }),
            Command::Forward => json!({ "action": "forward" }),
            Command::Navigate { url, typed } => match typed {
                Some(typed) => json!({ "action": "navigate", "url": url, "typed": typed }),
                None => json!({ "action": "navigate", "url": url }),
            },
            Command::Keep => json!({ "action": "keep" }),
            Command::HandBack => json!({ "action": "handBack" }),
            Command::Print => json!({ "action": "print" }),
            Command::Pip(on) => json!({ "action": "pip", "on": on }),
            Command::VideoPip => json!({ "action": "videoPip" }),
            Command::Zoom(factor) => json!({ "action": "zoom", "factor": factor }),
            Command::FillPassword => json!({ "action": "fillPassword" }),
            Command::SavePassword => json!({ "action": "savePassword" }),
            Command::ForgetPasswords => json!({ "action": "forgetPasswords" }),
            Command::Suggest { .. } | Command::Forget { .. } | Command::ClearHistory | Command::Panel(_) => return None,
        })
    }
}

/// Whether a command is given: always for a page of this Mac's browser (or a new tab's home);
/// for a page of another Computer's browser, by its rule (`Command::away`).
pub(crate) fn given(command: &Command, away: bool) -> bool {
    !away
        || match command.away() {
            Away::Off(_) => false,
        }
}

/// Where a command was chosen, which says whom it is for. As before the one door (c809cb2b):
/// the row's buttons, the field, its list and the panels acted on the browser tab in front when
/// they were pressed; the rows of the «⋯» menu and of the password menu kept the page that was
/// in front when the menu was OPENED, and went to that page whatever came in front meanwhile.
/// The door first read the tab in front for every command (09639b29), and a menu opened on one
/// page printed, zoomed or filled a password on another that a `browser.sync` had brought in
/// front (GPT-6.2 Astra's reading of 5afa950b).
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Chosen {
    /// For the browser tab in front now.
    Now,
    /// In a menu: for the page the menu was opened on (none: a new tab's home, which has no page).
    Menu(Option<String>),
    /// On a card of the native PiP deck: for that card's own page.
    Deck(String),
}

/// The browser tab in front, as the door reads it: its id, the page of this Mac's browser it
/// shows (none: a new tab's home), and the chat whose pages the browser's data are.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Front {
    pub(crate) tab: String,
    pub(crate) page: Option<String>,
    pub(crate) owner: String,
}

/// What a command comes to, at the door.
#[derive(Clone, Debug)]
pub(crate) enum Given {
    /// Nothing: refused (a window on another Computer), or with no one to give it to.
    Nothing,
    /// A message to this Mac's browser host.
    Helper(ToHelper),
    /// A new tab's first page: opened under the tab's own id, at this address.
    Open { tab: String, url: String },
    /// One of the browser's panels over the window, for the chat `owner`.
    Panel { panel: &'static str, owner: String },
}

impl Command {
    /// The one place that says what a command is given as, and to whom: `chosen` where it was
    /// chosen, `front` the browser tab in front now, `remote` a window on another Computer (then
    /// nothing, for every command: `Command::away`). A pure function of the three, so that a
    /// test holds each command to the recipient it had before the door (c809cb2b).
    pub(crate) fn addressed(self, chosen: &Chosen, front: Option<&Front>, remote: bool) -> Given {
        if !given(&self, remote) {
            return Given::Nothing;
        }
        // The page the command is for: the menu's/deck card's own, or the one in front now.
        let page = match chosen {
            Chosen::Menu(page) => page.clone(),
            Chosen::Deck(page) => Some(page.clone()),
            Chosen::Now => front.and_then(|front| front.page.clone()),
        };
        match self {
            // The field's list, of the tab in front; with none in front the field is no one's.
            Command::Suggest { text, held, seq } => match front {
                Some(front) => Given::Helper(ToHelper::BrowserSuggest { id: tab_surface(&front.tab), tab_id: page, text, held, seq }),
                None => Given::Nothing,
            },
            // From this Mac's history: the profile of the page in front, or the browser's own.
            Command::Forget { url, query } => Given::Helper(ToHelper::BrowserForget { tab_id: page, url, query }),
            Command::ClearHistory => Given::Helper(ToHelper::BrowserClearHistory { tab_id: page }),
            Command::Panel(panel) => match front {
                Some(front) => Given::Panel { panel, owner: front.owner.clone() },
                None => Given::Nothing,
            },
            // A new tab's first page: opened under its own id where its home was (`TabWindow::ensure_tab`).
            Command::Navigate { url, .. } if page.is_none() && *chosen == Chosen::Now => match front {
                Some(front) => Given::Open { tab: front.tab.clone(), url },
                None => Given::Nothing,
            },
            command => match (page, command.action()) {
                (Some(page), Some(action)) => Given::Helper(ToHelper::BrowserAction { tab_id: page, action }),
                _ => Given::Nothing,
            },
        }
    }
}

/// What the window says where a page of another Computer's browser would be: whose it is, by the
/// name the person gave that Computer at pairing, and its address if the workspace has one.
/// `open`: that Computer's browser holds the page now (the workspace names it); else the tab only
/// remembers where it was: the words promise neither that it is open nor that it will open by
/// itself (GPT-6.2 Astra's, adopted by the conductor).
pub(crate) fn away_words(computer: Option<&str>, url: Option<&str>, open: bool) -> (String, Option<String>) {
    let whose = whose(computer);
    let said = if open {
        cadrega_i18n::tf("shell.panel.thisPageIsOpenIn", &[("whose", &(whose).to_string())])
    } else {
        cadrega_i18n::tf("shell.panel.youCanOpenThisPage", &[("whose", &(whose).to_string())])
    };
    (said, url.filter(|url| !url.is_empty()).map(str::to_string))
}

fn whose(computer: Option<&str>) -> String {
    match computer {
        Some(name) => cadrega_i18n::tf("shell.panel.on", &[("name", &(name).to_string())]),
        None => cadrega_i18n::t("shell.panel.onTheOtherComputer").to_string(),
    }
}

/// What stands where the address field would be, in a window on another Computer: the tab's
/// address as that Computer's workspace has it, or, for a tab with none, that its browser is not
/// driven from here. There is no field to write in: an address written there would open nothing
/// (nothing is opened in this Mac's browser from such a window, and that Computer's browser is
/// not driven from it yet), and a field promises that it does.
pub(crate) fn still_address(computer: Option<&str>, url: Option<&str>) -> String {
    match url.filter(|url| !url.is_empty()) {
        Some(url) => url.to_string(),
        None => cadrega_i18n::tf("shell.panel.youCantControlTheBrowser", &[("value", &(whose(computer)).to_string())]),
    }
}

/// What the browser host draws Cadrega's own page for a failed load in (contracts shell.ts
/// `appThemeSchema`): the window's light or dark and the style's page, well and raised in it.
pub fn browser_theme(style: &crate::kit::style::StyleDoc, mode: crate::kit::Mode) -> serde_json::Value {
    use crate::kit::style::{MaterialId, StylePaint};
    let materials = crate::kit::style::style_materials(style, mode);
    let paint = |p: &StylePaint| {
        let mut v = serde_json::json!({ "top": p.top });
        if let Some(middle) = &p.middle {
            v["middle"] = middle.clone().into();
        }
        if let Some(bottom) = &p.bottom {
            v["bottom"] = bottom.clone().into();
        }
        v
    };
    let material = |id: MaterialId| {
        materials.get(&id).map(|m| {
            let mut v = serde_json::json!({ "fill": paint(&m.fill), "light": m.light, "shade": m.shade, "drop": m.drop });
            if let Some(edge) = &m.edge {
                v["edge"] = paint(edge);
            }
            v
        })
    };
    serde_json::json!({
        "dark": mode == crate::kit::Mode::Dark,
        "page": material(MaterialId::Page),
        "well": material(MaterialId::Well),
        "raised": material(MaterialId::Raised),
    })
}

/// What was written in the address field, as the address the browser goes to, decided as
/// the web build's row decides it (BrowserView.tsx `navigate`, of which this is a port, its
/// tests one by one): an HTTP or HTTPS URL as it is; this Mac's own hosts with `http://`
/// added (`localhost:3000`); what has a dot and no space with `https://`; anything else a
/// web search (BrowserAddress.tsx `searchUrl`). None for nothing, and for another scheme
/// (`file:`, `about:`), which the browser's pages are not opened at.
pub fn address(text: &str) -> Option<String> {
    // JavaScript's white space (`trim`, `\s`), which is Unicode's but for two characters.
    let space = |c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}';
    let value = text.trim_matches(space);
    if value.is_empty() {
        return None;
    }
    let lower = value.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Some(value.to_string());
    }
    let digit = |c: char| c.is_ascii_digit();
    // /^[a-z][a-z0-9+.-]*:/i, a scheme, unless /^(localhost|[\d.]+):\d+/i, a host and its port.
    let scheme = lower.starts_with(|c: char| c.is_ascii_lowercase()) && lower.find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))).is_some_and(|at| lower[at..].starts_with(':'));
    let numbers = lower.len() - lower.trim_start_matches(|c: char| digit(c) || c == '.').len();
    let host = lower.strip_prefix("localhost").or((numbers > 0).then(|| &lower[numbers..]));
    let port = host.and_then(|rest| rest.strip_prefix(':')).is_some_and(|port| port.starts_with(digit));
    if scheme && !port {
        return None;
    }
    // /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i
    let local = ["localhost", "127.0.0.1", "[::1]"].iter().any(|host| {
        let Some(rest) = lower.strip_prefix(host) else { return false };
        let rest = match rest.strip_prefix(':') {
            Some(port) if port.starts_with(digit) => port.trim_start_matches(digit),
            Some(_) => return false,
            None => rest,
        };
        rest.is_empty() || rest.starts_with('/')
    });
    Some(if local {
        format!("http://{value}")
    } else if !value.contains(space) && value.contains('.') {
        format!("https://{value}")
    } else {
        format!("https://www.google.com/search?q={}", encode_component(value))
    })
}

/// JavaScript's `encodeURIComponent`: every byte of the text as UTF-8 written `%XX`, but
/// letters, digits and `-_.!~*'()`.
fn encode_component(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => out.push(byte as char),
            _ => out += &format!("%{byte:02X}"),
        }
    }
    out
}

/// An address as the field shows it at rest: its host, without "www." (`displayUrl`).
fn host(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let rest = rest.strip_prefix("www.").unwrap_or(rest);
    rest.split('/').next().unwrap_or(rest).to_string()
}

/// A pill of the row: its ground and ring, round.
fn pill(theme: &Theme, round: bool) -> gpui::Div {
    pill_at(theme, round, 1.)
}

/// A pill `k` times its size (the Panoramica's picture of the row).
fn pill_at(theme: &Theme, round: bool, k: f32) -> gpui::Div {
    let ground = theme.panel.pill.clone();
    let corners = theme.corners;
    let size = if round { ROUND } else { PILL } * k;
    let ground = Surface { radius: size / 2., ..ground };
    div()
        .relative()
        .flex()
        .flex_none()
        .items_center()
        .h(px(size))
        .when(round, |d| d.w(px(size)).justify_center())
        .when(!round, |d| d.px(px(PAD * k)))
        .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &ground, corners, w)).absolute().inset_0())
}

/// The full view's row is a grid of max-content, 1fr and max-content: the address over the page's
/// column, 877 at most, the arrows at the left and the tools at the right. The widths of its
/// three columns in a row `w` wide.
fn full_columns(w: f32, inset: f32, gap: f32) -> (f32, f32, f32) {
    let (left, right) = (PAD + 2. * BUTTON + 7. + BUTTON + PAD, ROUND.max(PILL + 50.));
    let free = w - 2. * inset - 2. * gap;
    let middle = (free - left - right).clamp(0., ADDRESS_MAX);
    // The flexible columns share what the address leaves, each at least its content.
    let share = (free - middle) / 2.;
    let (c1, c3) = if share >= left && share >= right {
        (share, share)
    } else if left > right {
        (left, free - middle - left)
    } else {
        (free - middle - right, right)
    };
    (c1, middle, c3)
}

impl Shell {
    /// The browser tab in front of the chat in front, with its page's surface, if it is one.
    pub(crate) fn front_page(&self) -> Option<(String, String)> {
        let tab = self.front_browser_tab()?;
        self.tab_page(&tab).map(|(page, _)| (tab_surface(&tab.id), page))
    }

    /// The browser tab in front of the chat in front, with a page or a new tab's home.
    fn front_browser_tab(&self) -> Option<cadrega_core_client::WorkspaceTab> {
        // Only this Computer's native BrowserHost accepts these commands.
        self.current.local()?;
        let panel = self.panel_of(&self.current);
        let active = panel.active.filter(|_| panel.open)?;
        panel.tabs.into_iter().find(|t| t.id == active && matches!(t.kind, cadrega_core_client::TabKind::Browser))
    }

    /// Whether the browser tab in front shows a page of another Computer's browser (`tab_away`).
    pub(crate) fn front_away(&self) -> bool {
        self.front_browser_tab().is_some_and(|tab| self.tab_away(&tab))
    }

    /// A command of the browser's row, its field, its list or a panel: for the browser tab in
    /// front now (`Chosen::Now`).
    pub(crate) fn browser_command(&mut self, command: Command, cx: &mut Context<Self>) {
        self.browser_command_from(Chosen::Now, command, cx)
    }

    /// The one door for the commands of the browser's row, field, menus and panels (`Command`).
    /// What each is given as, and to whom, is said in one place (`Command::addressed`); in a
    /// window on another Computer none is given (`Command::away`): nothing reaches this Mac's
    /// helper, nothing of this Mac's browser is shown or cleared.
    pub(crate) fn browser_command_from(&mut self, chosen: Chosen, command: Command, cx: &mut Context<Self>) {
        let front = self.front_browser_tab().map(|tab| Front {
            page: self.tab_page(&tab).map(|(page, _)| page),
            // The chat in front by its local id (a Computer's chat in the single window has no tabs).
            owner: tab.browser.as_ref().map(|b| b.conversation_id.clone()).or(tab.owner.clone()).unwrap_or_else(|| self.current.local().unwrap_or_default().to_string()),
            tab: tab.id,
        });
        let zoom = if let Command::Zoom(factor) = command { Some(factor) } else { None };
        match command.addressed(&chosen, front.as_ref(), crate::core::window().is_some()) {
            Given::Nothing => return,
            Given::Helper(message) => {
                if let (Some(factor), ToHelper::BrowserAction { tab_id, .. }) = (zoom, &message) {
                    self.panel.browser.zoom.insert(tab_id.clone(), factor);
                }
                self.helper.send(&message);
            }
            Given::Open { tab, url } => {
                if let Some(tab) = self.front_browser_tab().filter(|front| front.id == tab) {
                    self.own_draft_tab(&tab, cx);
                }
                self.panel.browser.open_at(tab, url);
            }
            // One of the browser's popovers, the web build's own (OverlaySurface.tsx
            // `BrowserLayer`), for the chat whose pages they are, hung from the row.
            Given::Panel { panel, owner } => {
                let Some(body) = self.frame_for(&self.current.clone()).0.regions().body else { return };
                self.close_panel_menu(cx);
                self.show_overlay(serde_json::json!({ "kind": "browser", "args": { "panel": panel, "owner": owner, "row": [body.x, body.y + NAV, body.w] } }));
            }
        }
        cx.notify();
    }

    /// The same for the tabs of a new chat's space that goes (`space_gone`): the page the
    /// workspace names for the tab, as before (not one its row is still opening). None in a
    /// window on another Computer: the page is that Computer's.
    pub(crate) fn send_named_page_close(&self, tab: &cadrega_core_client::WorkspaceTab) -> Option<String> {
        let page = crate::shell::browser_page(tab).filter(|_| crate::core::window().is_none())?;
        self.helper.send(&ToHelper::BrowserAction { tab_id: page.clone(), action: serde_json::json!({ "action": "close" }) });
        Some(page)
    }

    /// The row over a browser tab's page.
    pub(crate) fn browser_row(&mut self, regions: &Regions, panel: &Panel, dx: f32, opacity: f32, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let body = regions.body.filter(|_| panel.open)?;
        let active = panel.active.as_ref()?;
        // Every browser tab has it, a new tab's home too: its address is where it starts.
        let tab = panel.tabs.iter().find(|t| &t.id == active && matches!(t.kind, cadrega_core_client::TabKind::Browser))?;
        let surface = tab_surface(&tab.id);
        // A page that lives in another Computer's browser (`tab_away`): the row says its address
        // as the workspace has it, and nothing of this Mac's browser is said of it.
        let info = if self.tab_away(tab) {
            PageInfo { url: tab.browser.as_ref().and_then(|b| b.url.clone()).unwrap_or_default(), ..Default::default() }
        } else {
            self.pages.get(&surface).cloned().unwrap_or_default()
        };
        // A new tab's home has no page to reload: the arrow rests dimmed, as the web build's.
        let live = self.tab_page(tab).is_some();
        let theme = self.theme.clone();
        let field = self.address_field(window, cx);
        // The field shows the page's address unless the person is writing in it.
        let editing = field.read(cx).focus_handle(cx).is_focused(window);
        // The field let go: its list goes with it.
        if !editing && (self.panel.browser.omni.open || self.panel.browser.omni.popover.is_some()) {
            self.omni_close(cx);
        }
        // On Cadrega's own page for a failed load, what the person typed.
        let shown = info.failure.as_ref().and_then(|f| f.typed.clone()).unwrap_or_else(|| info.url.clone());
        let state = &mut self.panel.browser;
        if !editing && (state.address_of.as_deref() != Some(surface.as_str()) || field.read(cx).text() != shown) {
            state.address_of = Some(surface.clone());
            field.update(cx, |f, cx| f.set_text(shown, cx));
        }
        // The reload arrow turns while the page loads, a turn in 1.2 s. Only a page the helper
        // holds says when it has loaded: of one that went with its helper, `loading` is what
        // it last said, and a frame asked for at every beat would never stop being.
        let turn = if info.loading && self.surfaces.has(&surface) {
            let since = *state.loading_since.get_or_insert_with(Instant::now);
            window.request_animation_frame();
            (since.elapsed().as_secs_f32() / 1.2).fract()
        } else {
            state.loading_since = None;
            0.
        };
        let ink = &theme.panel;
        let narrow = body.w <= 600.;
        let (inset, gap) = if narrow { (12., 8.) } else { (22., 14.) };

        let button = |id: &'static str, glyph: &'static str, enabled: bool| {
            let hover = ink.pill_hover;
            div()
                .id(id)
                .flex()
                .flex_none()
                .items_center()
                .justify_center()
                .size(px(BUTTON))
                .rounded(px(BUTTON / 2.))
                .text_color(ink.pill_ink)
                .when(!enabled, |d| d.opacity(0.35))
                .when(enabled, |d| d.hover(move |s| s.bg(hover)))
                .child(icon(glyph).size(px(GLYPH)))
        };
        let reload = div()
            .id("browser-reload")
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(px(BUTTON))
            .rounded(px(BUTTON / 2.))
            .text_color(ink.pill_ink)
            .when(!live, |d| d.opacity(0.35))
            .when(live, |d| {
                let hover = ink.pill_hover;
                d.hover(move |s| s.bg(hover)).on_click(cx.listener(|this, _, _, cx| this.browser_command(Command::Reload, cx)))
            })
            .child(svg().path("icons/refresh.svg").size(px(GLYPH)).flex_none().text_color(ink.pill_ink).with_transformation(Transformation::rotate(percentage(turn))));
        let nav = pill(&theme, false)
            .child(button("browser-back", "back", info.back).when(info.back, |d| d.on_click(cx.listener(|this, _, _, cx| this.browser_command(Command::Back, cx)))))
            .child(button("browser-forward", "forward", info.forward).when(info.forward, |d| d.on_click(cx.listener(|this, _, _, cx| this.browser_command(Command::Forward, cx)))))
            .child(div().w(px(1.)).h(px(16.)).mx(px(3.)).bg(ink.pill_rule))
            .child(reload);
        // The downloads' list is the web build's own panel, over the pages (OverlaySurface.tsx).
        // Dimmed for a page of another Computer's browser: these are this Mac's downloads.
        let away = self.tab_away(tab);
        // A circle as "⋯" is, its target of 28 in its middle: the two are one size, side by side.
        let tools = pill(&theme, true).child(button("browser-downloads", "download", !away).when(!away, |d| d.on_click(cx.listener(|this, _, _, cx| this.browser_command(Command::Panel("downloads"), cx)))));
        let more_place = {
            let row_right = body.x + dx + body.w - inset;
            (row_right - ROUND, body.y + (NAV - ROUND) / 2.)
        };
        let more = pill(&theme, true)
            .id("browser-more")
            .group("browser-more")
            .when(self.panel.menu.is_none(), |d| {
                let hover = ink.round_hover;
                // The pill paints its own opaque ground. Put the hover over it, under the icon.
                d.child(div().absolute().inset_0().rounded(px(ROUND / 2.)).group_hover("browser-more", move |s| s.bg(hover)))
            })
            .child(div().text_color(ink.pill_ink).child(icon("more").size(px(GLYPH))))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    if this.panel.menu_closed_by_press {
                        this.panel.menu_closed_by_press = false;
                    } else {
                        let (x, y) = more_place;
                        this.open_browser_menu(Anchor::Below { x, y, w: ROUND, h: ROUND }, window, cx);
                    }
                }),
            );
        // The person holds the page: the address says so for the moment, with «Tienila», and is
        // drawn again each time its countdown changes number.
        let held = info.held.filter(|_| info.controlled && live);
        if let Some(h) = held.filter(|h| !h.field) {
            let left = h.until - now_ms();
            if left > 0. {
                let wait = std::time::Duration::from_millis((left - ((left / 1000.).ceil() - 1.) * 1000.).max(1.) as u64 + 15);
                let due = Instant::now() + wait;
                let state = &mut self.panel.browser;
                if state.held_tick.is_none_or(|d| d <= Instant::now() || d > due) {
                    state.held_tick = Some(due);
                    cx.spawn(async move |this, cx| {
                        cx.background_executor().timer(wait).await;
                        let _ = this.update(cx, |shell, cx| {
                            shell.panel.browser.held_tick = None;
                            cx.notify();
                        });
                    })
                    .detach();
                }
            }
        }
        // In a window on another Computer there is no field: the address as words (`still_address`).
        let address = if self.tab_away(tab) {
            self.address_still(still_address(crate::core::computer_name(), Some(info.url.as_str())), !info.url.is_empty(), &theme)
        } else {
            self.address(&field, editing, &info.url, held, info.notice.clone(), info.failure.clone().filter(|_| live), &theme, cx)
        };

        // Beside the chat: arrows, the address taking what is left, the tools, "⋯". Over the
        // whole workspace: the address over the page's column, 877 at most, the arrows at the
        // left and the tools at the right (a grid of max-content, 1fr and max-content).
        let row = div()
            .absolute()
            .left(px(body.x + dx))
            .top(px(body.y))
            .w(px(body.w))
            .h(px(NAV))
            .opacity(opacity)
            .bg(ink.page_ground)
            .flex()
            .items_center()
            .px(px(inset))
            .typeset(Type::TAB, theme.font);
        let row = if panel.full && !narrow {
            let (c1, middle, c3) = full_columns(body.w, inset, gap);
            // The arrows' pill keeps its own width at the column's start (`justify-self: start`).
            row.child(div().w(px(c1)).flex_none().flex().child(nav))
                .child(div().w(px(gap)).flex_none())
                .child(div().w(px(middle)).flex_none().child(address))
                .child(div().w(px(gap)).flex_none())
                .child(div().w(px(c3)).flex_none().relative().h(px(ROUND)).child(div().absolute().right(px(50.)).top(px((ROUND - PILL) / 2.)).child(tools)).child(div().absolute().right_0().top_0().child(more)))
        } else {
            row.gap(px(gap)).child(nav).child(div().flex_1().min_w(px(30.)).child(address)).child(tools).child(more)
        };
        Some(row.into_any_element())
    }

    /// The address's place with words in it and nothing to write in or press (`still_address`):
    /// the field's ground, at rest. `address`: the words are an address, in the address's ink.
    fn address_still(&self, words: String, address: bool, theme: &Theme) -> AnyElement {
        let ink = &theme.panel;
        let ground = ink.address.clone();
        let corners = theme.corners;
        div()
            .id("browser-address-still")
            .relative()
            .flex()
            .items_center()
            .h(px(PILL))
            .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &ground, corners, w)).absolute().inset_0())
            .child(centred(words, if address { ink.address_text } else { ink.address_placeholder }, 1.))
            .into_any_element()
    }

    /// Where a browser tab's page would be, when it lives in the browser of the Computer this
    /// window is on (`tab_page_away`): a still word saying so, with its address. The page is not
    /// shown here, nor a copy of it opened in this Mac's browser.
    pub(crate) fn away_notice(&self, regions: &Regions, panel: &Panel, dx: f32, opacity: f32) -> Option<AnyElement> {
        let body = regions.body.filter(|_| panel.open)?;
        let active = panel.active.as_ref()?;
        let tab = panel.tabs.iter().find(|t| &t.id == active).filter(|t| self.tab_page_away(t))?;
        let browser = tab.browser.as_ref();
        let (said, address) = away_words(crate::core::computer_name(), browser.and_then(|b| b.url.as_deref()), browser.is_some_and(|b| b.tab_id.is_some()));
        let theme = &self.theme;
        Some(
            div()
                .absolute()
                .left(px(body.x + dx))
                .top(px(body.y + NAV))
                .w(px(body.w))
                .h(px((body.h - NAV).max(0.)))
                .opacity(opacity)
                .bg(theme.panel.page_ground)
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(px(6.))
                .px(px(24.))
                .typeset(Type::TAB, theme.font)
                .child(div().text_color(theme.text).child(said))
                .children(address.map(|address| div().max_w_full().truncate().text_color(theme.muted).child(address)))
                .into_any_element(),
        )
    }

    /// What a browser tab's row shows in the Panoramica (`browser_picture`), as one number: its
    /// picture is taken again when it changes (header/pictures.rs).
    pub(crate) fn browser_picture_stamp(&self, tab_id: &str, full: bool) -> Option<u64> {
        use std::hash::{Hash, Hasher};
        let tab = self.model.as_ref()?.workspace.as_ref()?.tabs.iter().find(|t| t.id == tab_id)?;
        let info = self.pages.get(&tab_surface(&tab.id)).cloned().unwrap_or_default();
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (if info.url.is_empty() { String::new() } else { host(&info.url) }).hash(&mut h);
        info.url.is_empty().hash(&mut h);
        cadrega_i18n::locale_gen().hash(&mut h);
        (info.back, info.forward, self.tab_page(tab).is_some(), full).hash(&mut h);
        Some(h.finish())
    }

    /// A browser tab's row as the Panoramica's window of the tab shows it, `k` times its size, as
    /// `header::picture` draws a chat's header there: its pills, arrows and address as the row
    /// has them now, in a row `w` wide (its width at home), nothing to press.
    pub(crate) fn browser_picture(&self, tab_id: &str, w: f32, k: f32, moving: bool, full: bool, radius: f32) -> Option<AnyElement> {
        let tab = self.model.as_ref()?.workspace.as_ref()?.tabs.iter().find(|t| t.id == tab_id)?.clone();
        let info = self.pages.get(&tab_surface(&tab.id)).cloned().unwrap_or_default();
        let live = self.tab_page(&tab).is_some();
        let theme = &self.theme;
        let ink = &theme.panel;
        let u = |v: f32| px(v * k);
        let narrow = w <= 600.;
        let (inset, gap) = if narrow { (12., 8.) } else { (22., 14.) };
        let glyph = |name: &'static str, on: bool| {
            div().flex().flex_none().items_center().justify_center().size(u(BUTTON)).text_color(ink.pill_ink).when(!on, |d| d.opacity(0.35)).child(icon(name).size(u(GLYPH)))
        };
        let reload = div()
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(u(BUTTON))
            .when(!live, |d| d.opacity(0.35))
            .child(svg().path("icons/refresh.svg").size(u(GLYPH)).flex_none().text_color(ink.pill_ink));
        let nav = pill_at(theme, false, k).child(glyph("back", info.back)).child(glyph("forward", info.forward)).child(div().w(u(1.)).h(u(16.)).mx(u(3.)).bg(ink.pill_rule)).child(reload);
        let tools = pill_at(theme, true, k).child(glyph("download", true));
        let more = pill_at(theme, true, k).child(div().text_color(ink.pill_ink).child(icon("more").size(u(GLYPH))));
        let ground = Surface { radius: PILL * k / 2., ..ink.address.clone() };
        let corners = theme.corners;
        let (text, color) = if info.url.is_empty() { (placeholder_text().to_string(), ink.address_placeholder) } else { (host(&info.url), ink.address_text) };
        let address = div()
            .relative()
            .h(u(PILL))
            .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &ground, corners, w)).absolute().inset_0())
            .child(centred(text, color, k));
        let row = div()
            .absolute()
            .left_0()
            .top_0()
            .w(px(w * k))
            .h(u(NAV))
            .rounded_tl(px(radius))
            .rounded_tr(px(radius))
            .bg(ink.page_ground)
            .flex()
            .items_center()
            .px(u(inset))
            .typeset(Type { size: crate::kit::text::moving_text(Type::TAB.size * k, moving), line: Type::TAB.line * k, ..Type::TAB }, theme.font);
        let row = if full && !narrow {
            let (c1, middle, c3) = full_columns(w, inset, gap);
            row.child(div().w(u(c1)).flex_none().flex().child(nav))
                .child(div().w(u(gap)).flex_none())
                .child(div().w(u(middle)).flex_none().child(address))
                .child(div().w(u(gap)).flex_none())
                .child(div().w(u(c3)).flex_none().relative().h(u(ROUND)).child(div().absolute().right(u(50.)).top(u((ROUND - PILL) / 2.)).child(tools)).child(div().absolute().right_0().top_0().child(more)))
        } else {
            row.gap(u(gap)).child(nav).child(div().flex_1().min_w(u(30.)).child(address)).child(tools).child(more)
        };
        Some(row.into_any_element())
    }

    /// The address: the page's host centred at rest, the field while written in, the
    /// placeholder centred while empty, and "go" at its end while there is something to go to.
    #[allow(clippy::too_many_arguments)]
    fn address(&self, field: &Entity<TextField>, editing: bool, url: &str, held: Option<Held>, word: Option<String>, failure: Option<PageFailure>, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        let ink = &theme.panel;
        let notice = word.or_else(|| held.map(|h| held_notice(h, now_ms()))).filter(|_| !editing);
        let failure = failure.filter(|_| !editing && notice.is_none());
        let at = self.panel.browser.address_box.clone();
        let text = field.read(cx).text().to_string();
        let mut ground = ink.address.clone();
        if editing {
            ground.fill = Paint::Solid(ink.address_hover);
            ground.shadows = ink.address_ring_focused.clone();
        }
        let hover_ground = Surface { fill: Paint::Solid(ink.address_hover), ..ink.address.clone() };
        let corners = theme.corners;
        let host = (!editing && !url.is_empty() && failure.is_none()).then(|| host(url));
        let empty = if editing { text.is_empty() } else { url.is_empty() };
        let muted = theme.muted;
        let go_hover = ink.go_hover;
        let field_focus = field.read(cx).focus_handle(cx);
        div()
            .id("browser-address")
            .group("browser-address")
            .relative()
            .flex()
            .items_center()
            .h(px(PILL))
            .pl(px(ADDRESS_PAD))
            .pr(px(PAD))
            .child(
                canvas(
                    move |b, _, _| {
                        let place = [f32::from(b.origin.x), f32::from(b.origin.y), f32::from(b.size.width), f32::from(b.size.height)];
                        // Where a check's script finds the field (scripts/shell/omnibox-check.mjs).
                        if at.get() != Some(place) && crate::switches::shell_debug().is_some() {
                            eprintln!("address {} {} {} {}", place[0], place[1], place[2], place[3]);
                        }
                        at.set(Some(place));
                    },
                    move |b, _, w, _| paint_surface(b, &ground, corners, w),
                )
                .absolute()
                .inset_0(),
            )
            .when(!editing, |d| {
                d.child(
                    div()
                        .absolute()
                        .inset_0()
                        .opacity(0.)
                        .group_hover("browser-address", |s| s.opacity(1.))
                        .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &hover_ground, corners, w)).size_full()),
                )
            })
            .when_some(host.filter(|_| notice.is_none()), |d, host| d.child(centred(host, ink.address_text, 1.)))
            .when(empty && notice.is_none() && failure.is_none(), |d| d.child(centred(placeholder_text().to_string(), ink.address_placeholder, 1.)))
            // Cadrega's own page for a failed load: what was typed, and at the right what went
            // wrong; with the words in the row, their line too, and «Riprova» «Cerca».
            .when_some(failure, |d, failure| {
                let row_words = failure.words == "row";
                // The line needs room: beside the chat the field is narrow, and the row says the
                // title and «Riprova» alone (the page says the rest only in the page variant).
                let roomy = self.panel.browser.address_box.get().is_none_or(|b| b[2] >= 460.);
                let line = row_words && roomy;
                let typed = failure.typed.clone().unwrap_or_else(|| self::host(&failure.url));
                let query = typed.clone();
                let link = |id: &'static str, label: &'static str| {
                    div()
                        .id(id)
                        .flex()
                        .flex_none()
                        .items_center()
                        .h(px(BUTTON))
                        .px(px(10.))
                        .rounded(px(BUTTON / 2.))
                        .text_color(ink.address_text)
                        .hover(move |s| s.bg(go_hover))
                        .child(label)
                        .on_mouse_down(MouseButton::Left, |_, window, cx| {
                            window.prevent_default();
                            cx.stop_propagation();
                        })
                };
                d.overflow_hidden()
                    .child(div().flex_1().min_w(px(40.)).truncate().text_color(ink.address_text).child(SharedString::from(typed)))
                    .child(
                        div()
                            .flex()
                            .flex_initial()
                            .min_w_0()
                            .overflow_hidden()
                            .gap(px(8.))
                            .pl(px(10.))
                            .pr(px(6.))
                            .items_baseline()
                            .text_size(px(13.))
                            .child(div().flex_none().text_color(ink.address_text).opacity(0.86).child(SharedString::from(failure.title.clone())))
                            .when(line, |d| d.child(div().min_w_0().truncate().text_color(muted).child(SharedString::from(failure.line.clone())))),
                    )
                    .when(row_words && failure.retry, |d| d.child(link("browser-retry", cadrega_i18n::t("common.retry")).on_click(cx.listener(|this, _, _, cx| this.browser_command(Command::Reload, cx)))))
                    .when(line && failure.search, |d| {
                        d.child(link("browser-search", cadrega_i18n::t("common.search")).on_click(cx.listener(move |this, _, _, cx| {
                            let url = format!("https://www.google.com/search?q={}", encode_component(&query));
                            this.browser_go_typed(url, Some(query.clone()), cx);
                        })))
                    })
            })
            .when_some(notice, |d, notice| {
                d.child(div().flex_1().min_w_0().flex().items_center().text_color(ink.address_text).child(div().min_w_0().truncate().child(SharedString::from(notice))))
                    .child(
                        div()
                            .id("browser-keep")
                            .flex()
                            .flex_none()
                            .items_center()
                            .h(px(BUTTON))
                            .px(px(10.))
                            .rounded(px(BUTTON / 2.))
                            .text_color(ink.address_text)
                            .hover(move |s| s.bg(go_hover))
                            .child(cadrega_i18n::t("shell.panel.keepPage"))
                            // Not the address's click, which would put the field there.
                            .on_mouse_down(MouseButton::Left, |_, window, cx| {
                                window.prevent_default();
                                cx.stop_propagation();
                            })
                            .on_click(cx.listener(|this, _, _, cx| this.browser_command(Command::Keep, cx))),
                    )
            })
            .when(editing, |d| {
                // The menu and the pages under the row don't necessarily take keyboard focus.
                // A press outside still ends the edit. The list has a window of its own.
                d.on_mouse_down_out(cx.listener(|this, _, window, cx| {
                    this.omni_close(cx);
                    if this.panel.browser.address_focused(window, cx) {
                        window.focus(&this.focus);
                    }
                }))
                .child(div().flex_1().min_w_0().overflow_hidden().child(field.clone()))
            })
            .when(editing && !text.trim().is_empty(), |d| {
                d.child(
                    div()
                        .id("browser-go")
                        .flex()
                        .flex_none()
                        .items_center()
                        .justify_center()
                        .size(px(BUTTON))
                        .rounded(px(BUTTON / 2.))
                        .text_color(ink.address_text)
                        .hover(move |s| s.bg(go_hover))
                        .child(icon("cxArrowUpRight").size(px(16.)))
                        .on_mouse_down(MouseButton::Left, |_, window, cx| {
                            window.prevent_default();
                            cx.stop_propagation();
                        })
                        .on_click(cx.listener(|this, _, window, cx| {
                            let text = this.panel.browser.address.as_ref().map(|f| f.read(cx).text().to_string()).unwrap_or_default();
                            this.go_to_address(&text, window, cx);
                        })),
                )
            })
            // The field handles selection first. Keep every click inside the address from
            // reaching the workspace underneath, which would take the keys back.
            .cursor_text()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    if !editing {
                        window.focus(&field_focus);
                        this.omni_ask(String::new(), false, window, cx);
                    } else if !this.panel.browser.omni.open {
                        // Reopen after Escape or a resize without resetting the edit.
                        let omni = &this.panel.browser.omni;
                        this.omni_ask(omni.typed.clone(), omni.held, window, cx);
                    }
                }),
            )
            .into_any_element()
    }

    fn go_to_address(&mut self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        if text.trim().is_empty() {
            return;
        }
        // What the browser does not go to stays in the field, to be put right: the web
        // build's row refuses it too («Inserisci un indirizzo HTTP o HTTPS»).
        let Some(url) = address(text) else { return };
        let typed = self.panel.browser.omni.typed.clone();
        self.browser_go_typed(url, Some(if typed.trim().is_empty() { text.to_string() } else { typed }), cx);
        window.focus(&self.focus);
    }

    /// The browser tab in front goes to an address: its page, or a new tab's first page, opened
    /// under its own id where its home was.
    pub(crate) fn browser_go(&mut self, url: String, cx: &mut Context<Self>) {
        self.browser_go_typed(url, None, cx)
    }

    /// The same, from the address field: `typed`, what the person typed there (an address chosen
    /// from its list counts as typed), so the host counts the visit as a typed one.
    pub(crate) fn browser_go_typed(&mut self, url: String, typed: Option<String>, cx: &mut Context<Self>) {
        self.browser_command(Command::Navigate { url, typed }, cx)
    }

    /// Asks the helper for the suggestions of the field's text (`browser.suggest`); the answer
    /// comes as `surface.suggestions` (`omni_answer`). An empty text: the pages most gone to.
    fn omni_ask(&mut self, text: String, held: bool, _window: &mut Window, cx: &mut Context<Self>) {
        // None for a page of another Computer's browser: the list would be this Mac's history.
        if self.front_browser_tab().is_none() || self.front_away() {
            return;
        }
        let state = &mut self.panel.browser;
        state.seq += 1;
        state.omni.asked = state.seq;
        state.omni.open = true;
        if text.is_empty() {
            state.omni.typed.clear();
            state.omni.highlight = None;
        }
        let seq = state.seq;
        self.browser_command(Command::Suggest { text, held, seq }, cx);
    }

    /// The helper's suggestions: the list shows them, and the field the completion, selected,
    /// while it still has just what was typed.
    pub(crate) fn omni_answer(&mut self, id: &str, seq: u64, completion: String, rows: Vec<OmniRow>, window: &mut Window, cx: &mut Context<Self>) {
        // A late answer must not update a dismissed list or show it over another tab.
        if !self.panel.browser.omni.accepts(seq) || self.front_browser_tab().map(|t| tab_surface(&t.id)).as_deref() != Some(id) {
            return;
        }
        let Some(field) = self.panel.browser.address.clone() else { return };
        if !field.read(cx).focus_handle(cx).is_focused(window) {
            return;
        }
        let typed = self.panel.browser.omni.typed.clone();
        if let Some(completion) = self.panel.browser.omni.answered(seq, completion, rows) {
            if field.read(cx).text() == typed {
                field.update(cx, |f, cx| f.set_completion(&typed, &completion, cx));
            } else {
                self.panel.browser.omni.completion.clear();
            }
        }
        // Each favicon decoded once; the ones no row shows any more go past a hundred.
        let omni = &mut self.panel.browser.omni;
        let wanted: Vec<String> = omni.rows.iter().filter_map(|r| if let OmniRow::Page { favicon: Some(url), .. } = r { Some(url.clone()) } else { None }).collect();
        if omni.icons.len() > 96 {
            omni.icons.retain(|url, _| wanted.contains(url));
        }
        for url in wanted {
            if !omni.icons.contains_key(&url) {
                if let Some(source) = PageInfo::favicon_image(&url) {
                    omni.icons.insert(url, source);
                }
            }
        }
        self.omni_show(window, cx);
    }

    /// The list under the field, as the rows are now: opened, or told its new rows and size.
    fn omni_show(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let state = &self.panel.browser;
        if !state.omni.open || state.omni.rows.is_empty() {
            return self.omni_hide(cx);
        }
        let Some([x, y, field_w, h]) = state.address_box.get() else { return };
        // As wide as the field, and never narrower than its rows need: beside the chat the field
        // is narrow, and the list grows to the left, inside the window.
        let window_w = f32::from(window.viewport_size().width);
        let w = field_w.max(420.).min(window_w - 16.);
        let x = (x + field_w - w).max(8.).min(x);
        let theme = self.theme.clone();
        let height = super::omnibox::height(state.omni.rows.len(), &theme);
        let place = || crate::popover::Place { at: (x, y + h + 3.), size: (w, height), interactive: true, glass: theme.glass.menus.map(|g| g.blur) };
        let (rows, highlight, typed, icons) = (state.omni.rows.clone(), state.omni.highlight, state.omni.typed.clone(), state.omni.icons.clone());
        if let Some(handle) = state.omni.popover {
            if let Some(view) = crate::popover::view::<Suggestions>(handle, cx) {
                let theme = theme.clone();
                view.update(cx, |list, cx| {
                    (list.rows, list.highlight, list.typed, list.icons, list.width, list.theme) = (rows, highlight, typed, icons, w, theme);
                    cx.notify();
                });
                crate::popover::place(handle, window, place(), cx);
                return;
            }
        }
        // What the list's rows do, back in the shell's window.
        let (shell, main) = (cx.entity().downgrade(), window.window_handle());
        let back = move |f: Box<dyn Fn(&mut Shell, &mut Window, &mut Context<Shell>)>| {
            let shell = shell.clone();
            move |cx: &mut App| {
                let _ = main.update(cx, |_, window, cx| {
                    let _ = shell.update(cx, |this, cx| f(this, window, cx));
                });
            }
        };
        let hands = Hands {
            open: std::rc::Rc::new({
                let back = back.clone();
                move |i, cx| back(Box::new(move |this, window, cx| this.omni_open_row(i, window, cx)))(cx)
            }),
            forget: std::rc::Rc::new({
                let back = back.clone();
                move |i, cx| back(Box::new(move |this, window, cx| this.omni_forget(i, window, cx)))(cx)
            }),
            hover: std::rc::Rc::new(move |i, cx| {
                back(Box::new(move |this, _, _| this.panel.browser.omni.highlight = i))(cx)
            }),
        };
        let popover = crate::popover::open(window, place(), cx, move |_, cx| cx.new(|_| Suggestions { rows, highlight, typed, icons, theme, width: w, hands }));
        self.panel.browser.omni.popover = popover;
    }

    /// The list's popover goes; what was typed stays.
    fn omni_hide(&mut self, cx: &mut Context<Self>) {
        if let Some(handle) = self.panel.browser.omni.popover.take() {
            // Withdraw before the next view paints, including during AppKit's close animation.
            crate::popover::withdraw(handle, cx);
        }
    }

    /// The field let go: the list goes, and nothing is completed.
    pub(crate) fn omni_close(&mut self, cx: &mut Context<Self>) {
        self.omni_hide(cx);
        let omni = &mut self.panel.browser.omni;
        omni.close();
        omni.rows.clear();
    }

    /// A key of the list's in the field (omnibox.rs `Omnibox::key`).
    fn omni_key(&mut self, key: Key, field: &Entity<TextField>, window: &mut Window, cx: &mut Context<Self>) {
        let text = field.read(cx).text().to_string();
        let was_open = self.panel.browser.omni.open;
        match self.panel.browser.omni.key(key, &text) {
            Effect::None => {
                if !was_open && self.panel.browser.omni.open {
                    let (typed, held) = (self.panel.browser.omni.typed.clone(), self.panel.browser.omni.held);
                    self.omni_ask(typed, held, window, cx);
                } else {
                    self.omni_show(window, cx);
                }
            }
            Effect::Open(i) => self.omni_open_row(i, window, cx),
            Effect::Go(text) => {
                self.omni_hide(cx);
                self.go_to_address(&text, window, cx);
            }
            Effect::Forget(i) => self.omni_forget(i, window, cx),
            Effect::Restore(typed) => {
                field.update(cx, |f, cx| f.set_text_at_end(typed, cx));
                self.omni_hide(cx);
            }
            Effect::Leave => {
                self.omni_close(cx);
                let shown = self
                    .front_page()
                    .and_then(|(s, _)| self.pages.get(&s).map(|p| p.failure.as_ref().and_then(|f| f.typed.clone()).unwrap_or_else(|| p.url.clone())))
                    .unwrap_or_default();
                field.update(cx, |f, cx| f.set_text(shown, cx));
                window.focus(&self.focus);
            }
        }
        cx.notify();
    }

    /// A row chosen: its page, the tab that shows it («Passa alla scheda»), or its search.
    fn omni_open_row(&mut self, i: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(row) = self.panel.browser.omni.rows.get(i).cloned() else { return };
        let typed = self.panel.browser.omni.typed.clone();
        self.omni_close(cx);
        window.focus(&self.focus);
        let typed_or = |text: &str| Some(if typed.trim().is_empty() { text.to_string() } else { typed.clone() });
        match row {
            OmniRow::Page { tab_id: Some(page), .. } => {
                let tab = self.panel_of(&self.current).tabs.into_iter().find(|t| crate::shell::browser_page(t).as_deref() == Some(page.as_str()));
                if let Some(tab) = tab {
                    self.select_tab(&tab.id, cx);
                }
            }
            OmniRow::Page { url, .. } => self.browser_go_typed(url.clone(), typed_or(&url), cx),
            OmniRow::Search { query, .. } => {
                let url = format!("https://www.google.com/search?q={}", encode_component(&query));
                self.browser_go_typed(url, typed_or(&query), cx);
            }
        }
        cx.notify();
    }

    /// × or ⇧⌦ on a row: the page, or the past search, forgotten, and the list asked again.
    fn omni_forget(&mut self, i: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(row) = self.panel.browser.omni.rows.get(i).cloned().filter(OmniRow::forgettable) else { return };
        let (url, query) = match row {
            OmniRow::Page { url, .. } => (Some(url), None),
            OmniRow::Search { query, .. } => (None, Some(query)),
        };
        self.browser_command(Command::Forget { url, query }, cx);
        let omni = &mut self.panel.browser.omni;
        omni.rows.remove(i);
        omni.highlight = omni.highlight.and_then(|h| if omni.rows.is_empty() { None } else { Some(h.min(omni.rows.len() - 1)) });
        let (typed, held) = (omni.typed.clone(), true);
        self.omni_show(window, cx);
        self.omni_ask(typed, held, window, cx);
    }

    /// A page is a chat's, and a new chat has none yet: its tab browses under the browser's
    /// own home, as the web build's does (`browserOwner`, the `browser.own` op), which stays
    /// the tab's when the chat starts. Here at once, then in the core.
    fn own_draft_tab(&mut self, tab: &cadrega_core_client::WorkspaceTab, cx: &mut Context<Self>) {
        if tab.browser.is_some() || self.current.local().is_none_or(|id| uuid::Uuid::parse_str(id).is_ok()) {
            return;
        }
        let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) else { return };
        let home = doc.browser_home.clone().unwrap_or_else(crate::header::new_id);
        self.workspace_op(crate::workspace::WorkspaceOp::BrowserOwn { tab: tab.id.clone(), home }, cx);
    }

    /// «Password e compilazione automatica»: what the browser host does with a site's password,
    /// a menu of its own from where the browser's was (the panel's menus have no submenus).
    fn open_password_menu(&mut self, anchor: Anchor, page: Option<String>, live: bool, window: &mut Window, cx: &mut Context<Self>) {
        // For the page the browser's menu was opened on (`Chosen::Menu`), as that menu's rows.
        let shell = cx.entity().downgrade();
        let act = |command: Command| {
            let (shell, page) = (shell.clone(), page.clone());
            move |cx: &mut App| {
                let _ = shell.update(cx, |this, cx| this.browser_command_from(Chosen::Menu(page.clone()), command.clone(), cx));
            }
        };
        let rows = vec![
            Row::item(cadrega_i18n::t("shell.panel.fillSavedPassword"), None, !live, act(Command::FillPassword)),
            Row::item(cadrega_i18n::t("shell.panel.savePasswordForThisSite"), None, !live, act(Command::SavePassword)),
            Row::item(cadrega_i18n::t("shell.panel.forgetPasswordForThisSite"), None, !live, act(Command::ForgetPasswords)),
            Row::Separator,
            Row::item(cadrega_i18n::t("shell.panel.passwordManager"), None, true, |_| {}),
        ];
        self.open_panel_menu(anchor, 274., true, rows, window, cx);
    }

    /// The address field, made once and kept.
    fn address_field(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Entity<TextField> {
        let ink = &self.theme.panel;
        let colours = [ink.address_text, ink.address_placeholder, ink.address_selection];
        if let Some(field) = self.panel.browser.address.clone().filter(|_| self.panel.browser.address_ink == Some(colours)) {
            return field;
        }
        self.panel.browser.address_ink = Some(colours);
        self.panel.browser.address_of = None;
        let style = FieldStyle { text: ink.address_text, placeholder: ink.address_placeholder, caret: ink.address_text, selection: ink.address_selection, size: 15. };
        let field = cx.new(|cx| TextField::new("", style, cx).with_list());
        cx.subscribe_in(&field, window, |this, field, event: &FieldEvent, window, cx| match event {
            FieldEvent::Changed { text, inserting } => {
                this.panel.browser.omni.edited(text, *inserting);
                let held = this.panel.browser.omni.held;
                this.omni_ask(text.clone(), held, window, cx);
            }
            FieldEvent::Up => this.omni_key(Key::Up, field, window, cx),
            FieldEvent::Down => this.omni_key(Key::Down, field, window, cx),
            FieldEvent::ShiftDelete => this.omni_key(Key::ShiftDelete, field, window, cx),
            FieldEvent::Submit(_) => this.omni_key(Key::Enter, field, window, cx),
            FieldEvent::Cancel => this.omni_key(Key::Escape, field, window, cx),
        })
        .detach();
        self.panel.browser.address = Some(field.clone());
        field
    }

    /// The browser's "⋯" (BrowserMenu.tsx): words only, 274 wide, under the button and on its
    /// right edge. What the browser host does for a page is here (find comes with its bar,
    /// not drawn yet); the web build's own panels (downloads, history, the device bar,
    /// passwords, clearing data) are dimmed until the shell draws them.
    fn open_browser_menu(&mut self, anchor: Anchor, window: &mut Window, cx: &mut Context<Self>) {
        // A new tab has the menu too, what needs a page dimmed. For a page of another Computer's
        // browser every command is dimmed (`Command::away`): the menu is this Mac's browser's.
        let away = self.front_away();
        let page = self.front_page().map(|(_, page)| page).unwrap_or_default();
        let live = !page.is_empty() && self.pages.get(&tab_surface(&self.panel_of(&self.current).active.unwrap_or_default())).is_some_and(|p| !p.url.is_empty() && p.url != "about:blank");
        let zoom = self.panel.browser.zoom.get(&page).copied().unwrap_or(1.);
        let shell = cx.entity().downgrade();
        // A row of the menu is for the page the menu was opened on (`Chosen::Menu`), whatever
        // tab is in front when it is chosen: as before the one door.
        let chosen = (!page.is_empty()).then(|| page.clone());
        let act = |command: Command| {
            let (shell, chosen) = (shell.clone(), chosen.clone());
            move |cx: &mut App| {
                let _ = shell.update(cx, |this, cx| this.browser_command_from(Chosen::Menu(chosen.clone()), command.clone(), cx));
            }
        };
        // «Download», «Cronologia», «Cancella dati»: a panel of the tab in front when it is
        // chosen, as before (the panel is hung from that tab's row).
        let panel = |name: &'static str| {
            let shell = shell.clone();
            move |cx: &mut App| {
                let _ = shell.update(cx, |this, cx| this.browser_command(Command::Panel(name), cx));
            }
        };
        let set_zoom = {
            let (shell, chosen) = (shell.clone(), chosen.clone());
            std::rc::Rc::new(move |factor: f32, cx: &mut App| {
                let _ = shell.update(cx, |this, cx| this.browser_command_from(Chosen::Menu(chosen.clone()), Command::Zoom(factor), cx));
            })
        };
        let dim = |label: &'static str| Row::item(label, None, true, |_| {});
        let passwords = {
            let (shell, main, chosen) = (shell.clone(), window.window_handle(), chosen.clone());
            move |cx: &mut App| {
                let (shell, chosen) = (shell.clone(), chosen.clone());
                let _ = main.update(cx, |_, window, cx| {
                    let _ = shell.update(cx, |this, cx| this.open_password_menu(anchor, chosen, live, window, cx));
                });
            }
        };
        // A page the person holds or took (docs/browser.md, «Cursore dell'agente e takeover»).
        let info = if away { PageInfo::default() } else { self.pages.get(&tab_surface(&self.panel_of(&self.current).active.unwrap_or_default())).cloned().unwrap_or_default() };
        let mut hold = Vec::new();
        if info.controlled && (info.held.is_some() || info.taken_over) {
            hold.push(Row::Separator);
            if info.held.is_some() {
                hold.push(Row::item(cadrega_i18n::t("shell.panel.keepPage"), None, false, act(Command::Keep)));
            }
            hold.push(Row::item(cadrega_i18n::t("shell.panel.returnToAgent"), None, false, act(Command::HandBack)));
        }
        // Any page in the picture-in-picture by the person's choice, as the agents' pages are, and a
        // playing video in Chromium's own floating window (docs/browser.md, «Picture-in-Picture»).
        let pin = if info.pinned { cadrega_i18n::t("shell.panel.exitPictureInPicture") } else { cadrega_i18n::t("shell.panel.showInPictureInPicture") };
        let mut rows = vec![
            dim(cadrega_i18n::t("shell.panel.findOnPage")),
            Row::item(cadrega_i18n::t("shell.panel.print"), None, !live, act(Command::Print)),
            Row::item(pin, None, !live, act(Command::Pip(!info.pinned))),
        ];
        if info.video {
            rows.push(Row::item(cadrega_i18n::t("shell.panel.videoInPiP"), None, false, act(Command::VideoPip)));
        }
        rows.extend([
            Row::Separator,
            Row::Zoom { value: zoom, enabled: live, set: set_zoom },
            Row::Separator,
            dim(cadrega_i18n::t("shell.panel.showDeviceToolbar")),
            dim(cadrega_i18n::t("shell.panel.takeScreenshot")),
            Row::Separator,
            dim(cadrega_i18n::t("shell.panel.importCookiesAndPasswords")),
            Row::item(cadrega_i18n::t("shell.panel.passwordsAndAutofill"), None, away, passwords).leading(),
            Row::item(cadrega_i18n::t("shell.panel.downloads"), None, away, panel("downloads")),
            Row::item(cadrega_i18n::t("shell.panel.history"), None, away, panel("history")),
            Row::item(cadrega_i18n::t("shell.panel.clearBrowsingHistory"), None, away, act(Command::ClearHistory)),
            Row::item(cadrega_i18n::t("shell.panel.clearBrowsingData"), None, away, panel("clear")),
        ]);
        rows.extend(hold);
        rows.extend([Row::Separator, dim(cadrega_i18n::t("shell.panel.browserSettings"))]);
        self.open_panel_menu(anchor, 274., true, rows, window, cx);
    }
}

/// Milliseconds since the epoch, the helper's clock for a held page's `until`.
fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_millis() as f64)
}

/// What the row says while the person holds the page (docs/browser.md, «Cursore dell'agente e
/// takeover»): until when, or that a field of theirs keeps it.
pub fn held_notice(held: Held, now_ms: f64) -> String {
    let then = if held.field {
        cadrega_i18n::t("shell.panel.theAgentIsWaitingFor").to_string()
    } else {
        let seconds = ((held.until - now_ms) / 1000.).ceil();
        if seconds >= 1. { cadrega_i18n::tf("shell.panel.theAgentResumesInS", &[("value", &(seconds as i64).to_string())]) } else { cadrega_i18n::t("shell.panel.theAgentIsResumingNow").to_string() }
    };
    cadrega_i18n::tf("shell.panel.youreUsingThePage", &[("then", &(then).to_string())])
}

/// The address's words at rest, the same line in the live row and its Panoramica picture: in
/// the capsule's middle while they fit, 14 from either end; in a field narrower than they are
/// they begin where the field does and end in "…". Never cut at both ends, as a line centred
/// over a box too narrow for it was («ɔ inserisci |» for «Cerca o inserisci un URL»).
///
/// The line is a flex item as wide as its words that may shrink to nothing (`min_w_0`): with
/// room it keeps its width and `justify_center` puts it in the middle; without, it takes the
/// room there is and cuts its words there (vendor/CADREGA.md: a truncating line measured again
/// at the width it is given, never at a 0 px probe's).
fn centred(text: impl IntoElement, color: Hsla, scale: f32) -> impl IntoElement {
    div()
        .absolute()
        .left(px(ADDRESS_PAD * scale))
        .right(px(ADDRESS_PAD * scale))
        .top_0()
        .bottom_0()
        .flex()
        .items_center()
        .justify_center()
        .text_color(color)
        .child(div().flex_initial().min_w_0().truncate().child(text))
}

#[cfg(test)]
mod tests {
    use super::*;
    /// One of each command, named: `name` has no wildcard, so a command added to the list is
    /// named here or the tests do not build, and then it is missing from `ALL` below.
    fn name(command: &Command) -> &'static str {
        match command {
            Command::Reload => "reload",
            Command::Back => "back",
            Command::Forward => "forward",
            Command::Navigate { .. } => "navigate",
            Command::Keep => "keep",
            Command::HandBack => "handBack",
            Command::Print => "print",
            Command::Pip(_) => "pip",
            Command::VideoPip => "videoPip",
            Command::Zoom(_) => "zoom",
            Command::FillPassword => "fillPassword",
            Command::SavePassword => "savePassword",
            Command::ForgetPasswords => "forgetPasswords",
            Command::Suggest { .. } => "suggest",
            Command::Forget { .. } => "forget",
            Command::ClearHistory => "clearHistory",
            Command::Panel(_) => "panel",
        }
    }
    const ALL: [&str; 17] = ["reload", "back", "forward", "navigate", "keep", "handBack", "print", "pip", "videoPip", "zoom", "fillPassword", "savePassword", "forgetPasswords", "suggest", "forget", "clearHistory", "panel"];
    fn every_command() -> Vec<Command> {
        vec![
            Command::Reload,
            Command::Back,
            Command::Forward,
            Command::Navigate { url: "https://example.com/".into(), typed: Some("example".into()) },
            Command::Keep,
            Command::HandBack,
            Command::Print,
            Command::Pip(true),
            Command::VideoPip,
            Command::Zoom(1.1),
            Command::FillPassword,
            Command::SavePassword,
            Command::ForgetPasswords,
            Command::Suggest { text: "ex".into(), held: false, seq: 1 },
            Command::Forget { url: Some("https://example.com/".into()), query: None },
            Command::ClearHistory,
            Command::Panel("downloads"),
            Command::Panel("history"),
            Command::Panel("clear"),
        ]
    }

    #[test]
    fn on_a_page_of_another_computer_s_browser_no_command_of_the_panel_is_given() {
        // Astra's review of 2026-11-21: «Cancella cronologia di navigazione», given while looking
        // at a page of the Mac mini's, cleared the history of the MacBook's browser (its tab had no
        // page here, and the command went with none). The rule is for every command, declared one
        // by one (`Command::away`), not for that row.
        let commands = every_command();
        let named: std::collections::BTreeSet<&str> = commands.iter().map(name).collect();
        assert_eq!(named, ALL.into_iter().collect(), "a command is missing from the list the rule is tried on");
        for command in &commands {
            assert!(!given(command, true), "{} is given for a page of another Computer's browser", name(command));
            assert!(given(command, false), "{} is not given for a page of this Mac's browser", name(command));
            let Away::Off(why) = command.away();
            assert!(why.len() > 20, "{} does not say why", name(command));
        }
        // A page's commands are the browser host's actions, by the names it takes; the others
        // are messages or panels of their own.
        for command in &commands {
            let action = command.action().map(|a| a["action"].as_str().unwrap_or_default().to_string());
            match name(command) {
                "suggest" | "forget" | "clearHistory" | "panel" => assert_eq!(action, None),
                named => assert_eq!(action.as_deref(), Some(named)),
            }
        }
    }

    /// Where a command was chosen on c809cb2b, before the one door, read from its
    /// panel/browser.rs: in the row, the field, its list or a panel (it acted on the tab in front
    /// then: `Shell::browser`, `browser_go_typed`, `omni_ask`, `omni_forget`, `browser_panel`), or
    /// in the «⋯» menu and the password menu (it kept the page the menu was opened on:
    /// `open_browser_menu`'s `act` and `set_zoom`, `open_password_menu`'s `act`, the row
    /// «Cancella cronologia di navigazione»). No wildcard: a command added is placed here.
    #[derive(Clone, Copy, PartialEq)]
    enum Place {
        Front,
        Menu,
        /// «Tienila»: a button of the row, and a row of the menu.
        Both,
    }
    fn before(command: &Command) -> Place {
        match command {
            Command::Reload | Command::Back | Command::Forward | Command::Navigate { .. } => Place::Front,
            Command::Suggest { .. } | Command::Forget { .. } | Command::Panel(_) => Place::Front,
            Command::Keep => Place::Both,
            Command::HandBack | Command::Print | Command::Pip(_) | Command::VideoPip | Command::Zoom(_) => Place::Menu,
            Command::FillPassword | Command::SavePassword | Command::ForgetPasswords | Command::ClearHistory => Place::Menu,
        }
    }
    /// What a command came to, as JSON: the helper's message, or the shell's own doing.
    fn came_to(given: Given) -> serde_json::Value {
        use serde_json::json;
        match given {
            Given::Nothing => json!(null),
            Given::Helper(message) => serde_json::to_value(&message).unwrap(),
            Given::Open { tab, url } => json!({ "open": tab, "url": url }),
            Given::Panel { panel, owner } => json!({ "panel": panel, "owner": owner }),
        }
    }

    #[test]
    fn every_command_goes_to_whom_it_went_before_the_one_door() {
        // GPT-6.2 Astra's reading of 5afa950b: with the one door (09639b29) every command read the
        // tab in front when it was given, and «Stampa», the zoom and the passwords, chosen in the
        // menu of A, went to B, which a `browser.sync` had brought in front meanwhile. On c809cb2b
        // they went to A's page, kept by the menu. This holds each command of the list to its
        // recipient there: the menu opened on A (its page `page-a`), then B in front (`page-b`).
        use serde_json::json;
        let b = Front { tab: "B".into(), page: Some("page-b".into()), owner: "chat-b".into() };
        let menu_of_a = Chosen::Menu(Some("page-a".into()));
        let action = |page: &str, action: serde_json::Value| json!({ "type": "browser.action", "tabId": page, "action": action });
        let commands = every_command();
        let mut tried = std::collections::BTreeSet::new();
        for command in &commands {
            tried.insert(name(command));
            // As c809cb2b built each message, for the page `to`.
            let expected = |to: &str| match command {
                Command::Reload => action(to, json!({ "action": "reload" })),
                Command::Back => action(to, json!({ "action": "back" })),
                Command::Forward => action(to, json!({ "action": "forward" })),
                Command::Navigate { url, typed } => action(to, json!({ "action": "navigate", "url": url, "typed": typed })),
                Command::Keep => action(to, json!({ "action": "keep" })),
                Command::HandBack => action(to, json!({ "action": "handBack" })),
                Command::Print => action(to, json!({ "action": "print" })),
                Command::Pip(on) => action(to, json!({ "action": "pip", "on": on })),
                Command::VideoPip => action(to, json!({ "action": "videoPip" })),
                Command::Zoom(factor) => action(to, json!({ "action": "zoom", "factor": factor })),
                Command::FillPassword => action(to, json!({ "action": "fillPassword" })),
                Command::SavePassword => action(to, json!({ "action": "savePassword" })),
                Command::ForgetPasswords => action(to, json!({ "action": "forgetPasswords" })),
                Command::Suggest { text, held, seq } => json!({ "type": "browser.suggest", "id": "tab:B", "tabId": to, "text": text, "held": held, "seq": seq }),
                Command::Forget { url, .. } => json!({ "type": "browser.forget", "tabId": to, "url": url }),
                Command::ClearHistory => json!({ "type": "browser.clearHistory", "tabId": to }),
                Command::Panel(panel) => json!({ "panel": panel, "owner": "chat-b" }),
            };
            let place = before(command);
            if place != Place::Front {
                // Chosen in A's menu, B in front by now: A's page has it. Not B's.
                let given = came_to(command.clone().addressed(&menu_of_a, Some(&b), false));
                assert_eq!(given, expected("page-a"), "{} chosen in A's menu", name(command));
                // And with no browser tab in front at all (the panel closed meanwhile): still A's.
                assert_eq!(came_to(command.clone().addressed(&menu_of_a, None, false)), expected("page-a"), "{} chosen in A's menu, no tab in front", name(command));
            }
            if place != Place::Menu {
                // Pressed in the row, the field, the list or a panel: the tab in front now.
                let given = came_to(command.clone().addressed(&Chosen::Now, Some(&b), false));
                assert_eq!(given, expected("page-b"), "{} given now", name(command));
            }
            // In a window on another Computer: nothing, wherever it was chosen.
            for chosen in [&Chosen::Now, &menu_of_a] {
                assert_eq!(came_to(command.clone().addressed(chosen, Some(&b), true)), json!(null), "{} in a window on another Computer", name(command));
            }
        }
        assert_eq!(tried, ALL.into_iter().collect(), "a command is missing from the list tried");

        // A new tab's home in front (no page yet), as on c809cb2b: an address opens its first page
        // under the tab's own id; what needs a page does nothing; the field's list and the
        // history are the browser's own (no page named); the panels are the tab's chat's.
        let home = Front { tab: "B".into(), page: None, owner: "chat-b".into() };
        let now = |command: Command, front: Option<&Front>| came_to(command.addressed(&Chosen::Now, front, false));
        assert_eq!(now(Command::Navigate { url: "https://example.com/".into(), typed: None }, Some(&home)), json!({ "open": "B", "url": "https://example.com/" }));
        assert_eq!(now(Command::Reload, Some(&home)), json!(null));
        assert_eq!(now(Command::Suggest { text: "ex".into(), held: false, seq: 1 }, Some(&home)), json!({ "type": "browser.suggest", "id": "tab:B", "text": "ex", "held": false, "seq": 1 }));
        assert_eq!(now(Command::Panel("history"), Some(&home)), json!({ "panel": "history", "owner": "chat-b" }));
        // The menu of a new tab's home kept no page: its rows that need one do nothing, and
        // «Cancella cronologia di navigazione» clears the browser's own history.
        let menu_of_home = Chosen::Menu(None);
        assert_eq!(came_to(Command::Print.addressed(&menu_of_home, Some(&b), false)), json!(null));
        assert_eq!(came_to(Command::ClearHistory.addressed(&menu_of_home, Some(&b), false)), json!({ "type": "browser.clearHistory" }));
        // No browser tab in front: the row and the field are not there; a row of the list
        // forgotten then was forgotten from the browser's own history, as before.
        assert_eq!(now(Command::Reload, None), json!(null));
        assert_eq!(now(Command::Navigate { url: "https://example.com/".into(), typed: None }, None), json!(null));
        assert_eq!(now(Command::Suggest { text: "ex".into(), held: false, seq: 1 }, None), json!(null));
        assert_eq!(now(Command::Panel("history"), None), json!(null));
        assert_eq!(now(Command::Forget { url: Some("https://example.com/".into()), query: None }, None), json!({ "type": "browser.forget", "url": "https://example.com/" }));
    }

    #[test]
    fn the_browser_s_commands_leave_through_one_door() {
        // The messages that act on this Mac's browser are made in `Command::addressed` (what each
        // command is given as, and to whom, by the rule) and in the two closes of a tab's page;
        // the browser's own panel over the pages is shown in `browser_command_from`. Nowhere else
        // in the shell: a command given from a new place would pass the rule by.
        let needles = [["ToHelper::", "BrowserAction"].concat(), ["ToHelper::", "BrowserSuggest"].concat(), ["ToHelper::", "BrowserForget"].concat(), ["ToHelper::", "BrowserClearHistory"].concat(), ["\"kind\": ", "\"browser\""].concat()];
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        crate::say::sources(&root, &mut files);
        let mut found = Vec::new();
        for file in files {
            let shown = file.strip_prefix(&root).unwrap().display().to_string();
            // The messages' own definition and its tests; and the main line's code as its commit
            // has it, which only the tests build (baseline.rs holds this build's to it).
            if shown == "protocol.rs" || shown.starts_with("baseline_c809cb2b") {
                continue;
            }
            let source = std::fs::read_to_string(&file).unwrap();
            // Comments are not code; strings stay (the overlay's kind is one).
            let code: String = source.lines().map(|line| line.split("//").next().unwrap_or_default()).collect::<Vec<_>>().join("\n");
            let doors: Vec<std::ops::Range<usize>> = ["fn addressed(", "fn browser_command_from(", "fn send_page_close(", "fn send_named_page_close("]
                .iter()
                .filter(|_| shown == "panel/browser.rs")
                .filter_map(|door| {
                    let from = code.find(door)?;
                    Some(from..from + code[from..].find("\n    }\n")?)
                })
                .collect();
            for needle in &needles {
                for (at, _) in code.match_indices(needle.as_str()) {
                    if !doors.iter().any(|door| door.contains(&at)) {
                        found.push(format!("{shown}: {needle} outside the browser's door"));
                    }
                }
            }
            if shown == "panel/browser.rs" {
                assert_eq!(doors.len(), 4, "the doors were not found in panel/browser.rs");
                // A menu's rows are for the page the menu was opened on, as before the one door:
                // none is given to «the tab in front» when it is chosen, but the panels, which
                // hang from that tab's row.
                for menu in ["fn open_browser_menu(", "fn open_password_menu("] {
                    let from = code.find(menu).unwrap_or_else(|| panic!("{menu} was not found"));
                    let body = &code[from..from + code[from..].find("\n    }\n").unwrap()];
                    assert!(body.contains(".browser_command_from(Chosen::Menu("), "{menu} gives its rows to no page of its own");
                    let now = body.matches(".browser_command(").count();
                    assert_eq!(now, body.matches(".browser_command(Command::Panel(name)").count(), "{menu} gives a row to the tab in front when it is chosen");
                }
            }
        }
        assert!(found.is_empty(), "{}", found.join("\n"));
    }

    #[test]
    fn a_held_page_says_when_the_agent_goes_on() {
        let at = 1_700_000_000_000.;
        assert_eq!(held_notice(Held { until: at + 4000., field: false }, at), "Stai usando la pagina · l'agente riprende tra 4 s");
        assert_eq!(held_notice(Held { until: at + 3001., field: false }, at), "Stai usando la pagina · l'agente riprende tra 4 s");
        assert_eq!(held_notice(Held { until: at + 3000., field: false }, at), "Stai usando la pagina · l'agente riprende tra 3 s");
        assert_eq!(held_notice(Held { until: at, field: false }, at), "Stai usando la pagina · l'agente riprende ora");
        assert_eq!(held_notice(Held { until: at + 4000., field: true }, at), "Stai usando la pagina · l'agente aspetta che tu lasci il campo");
    }

    #[test]
    fn an_svg_favicon_keeps_its_colours() {
        let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#1877f2"/></svg>"##;
        let frame = super::svg_picture(svg, 64).expect("drawn");
        let px = frame.buffer().get_pixel(32, 32).0;
        // BGRA: blue first.
        assert_eq!(px, [0xf2, 0x77, 0x18, 0xff]);
        assert_eq!(frame.buffer().dimensions(), (64, 64));
    }

    #[test]
    fn the_browser_hears_the_style_s_page_well_and_raised_in_the_window_s_mode() {
        let fume = crate::kit::style::StyleDoc::certified_one("fume").expect("Fumé");
        let dark = super::browser_theme(&fume, crate::kit::Mode::Dark);
        assert_eq!(dark["dark"], true);
        assert_eq!(dark["page"]["fill"]["top"], "#141414");
        assert_eq!(dark["well"]["fill"]["top"], "#181818");
        let light = super::browser_theme(&fume, crate::kit::Mode::Light);
        assert_eq!(light["dark"], false);
        assert_eq!(light["well"]["fill"]["top"], "#e6e6e6");
        assert!(light["raised"]["drop"].is_number());
    }

    #[test]
    fn addresses_read_as_the_web_build_reads_them() {
        let goes = |text: &str| address(text).unwrap_or_else(|| "refused".into());
        assert_eq!(goes("example.com"), "https://example.com");
        assert_eq!(goes("https://a.b/c"), "https://a.b/c");
        assert_eq!(goes("http://x"), "http://x");
        assert_eq!(goes("HTTP://Example.com/A b"), "HTTP://Example.com/A b");
        assert_eq!(goes("  example.com/a?b=c#d \n"), "https://example.com/a?b=c#d");
        assert_eq!(goes("file.txt"), "https://file.txt");
        assert_eq!(goes("bücher.de"), "https://bücher.de");
        // This Mac's own hosts are HTTP's, with or without a port and a path.
        assert_eq!(goes("localhost"), "http://localhost");
        assert_eq!(goes("localhost:3000"), "http://localhost:3000");
        assert_eq!(goes("LocalHost:3000/a/b"), "http://LocalHost:3000/a/b");
        assert_eq!(goes("127.0.0.1:5173"), "http://127.0.0.1:5173");
        assert_eq!(goes("127.0.0.1/x"), "http://127.0.0.1/x");
        assert_eq!(goes("[::1]:8080"), "http://[::1]:8080");
        // Any other host with a port is HTTPS's, as the web build has it.
        assert_eq!(goes("192.168.1.10:8080"), "https://192.168.1.10:8080");
        assert_eq!(goes("127.0.0.10:80"), "https://127.0.0.10:80");
        // A search: the query as `encodeURIComponent` writes it.
        assert_eq!(goes("what is x"), "https://www.google.com/search?q=what%20is%20x");
        assert_eq!(goes("due parole"), "https://www.google.com/search?q=due%20parole");
        assert_eq!(goes("c# & c++"), "https://www.google.com/search?q=c%23%20%26%20c%2B%2B");
        assert_eq!(goes("perché no?"), "https://www.google.com/search?q=perch%C3%A9%20no%3F");
        assert_eq!(goes("a.b c"), "https://www.google.com/search?q=a.b%20c");
        assert_eq!(goes("localhostx"), "https://www.google.com/search?q=localhostx");
        assert_eq!(goes("localhost:"), "refused");
        assert_eq!(goes("it's (a) test!~*"), "https://www.google.com/search?q=it's%20(a)%20test!~*");
        assert_eq!(goes("日本"), "https://www.google.com/search?q=%E6%97%A5%E6%9C%AC");
        // Another scheme than HTTP's is refused, a host and its port is not one.
        for refused in ["", "   ", "about:blank", "file:///etc/hosts", "ftp://a.b", "mailto:a@b.c", "javascript:alert(1)", "example.com:8080", "localhost:x"] {
            assert_eq!(goes(refused), "refused", "{refused}");
        }
        assert_eq!(host("https://www.example.com/a/b"), "example.com");
        assert_eq!(host("about:blank"), "about:blank");
    }

    #[test]
    fn the_row_is_on_the_one_scale_and_its_capsules_are_concentric() {
        // A bar of 52; every control in it 36; a target inside a capsule 28, 4 from its edge.
        assert_eq!((NAV, PILL, ROUND, BUTTON, PAD), (52., 36., 36., 28., 4.));
        // The downloads and "⋯" are one circle: it was 38 beside 36.
        assert_eq!(ROUND, PILL);
        // R = r + pad: the capsule's corner is its target's and the distance between them.
        assert_eq!(PILL / 2., BUTTON / 2. + PAD);
        // A control stands 8 from the bar's top and foot, as in the gallery's bar of 52 beside it.
        assert_eq!((NAV - PILL) / 2., 8.);
        // The arrows' capsule (4 + 28 + 28 + 3 + 1 + 3 + 28 + 4) and the two circles 14 apart
        // are the full view's side columns where the address takes the rest.
        assert_eq!(full_columns(400., 22., 14.), (99., 143., 86.));
        // The theme draws them so in every certified style and mode: corners of 18.
        let appearance = crate::kit::theme::Appearance::default();
        for style in crate::kit::style::StyleDoc::certified() {
            for mode in [crate::kit::Mode::Dark, crate::kit::Mode::Light] {
                let t = Theme::new(&appearance, &style, mode);
                assert_eq!((t.panel.pill.radius, t.panel.address.radius), (PILL / 2., PILL / 2.), "{} {mode:?}", style.id);
            }
        }
    }

    /// The row's controls as `browser_row` builds them, with nothing to press.
    struct Row(Theme);

    impl gpui::Render for Row {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let target = || div().flex_none().size(px(BUTTON));
            div()
                .flex()
                .items_center()
                .h(px(NAV))
                .gap(px(8.))
                .child(
                    pill(&self.0, false)
                        .debug_selector(|| "nav".into())
                        .child(target().debug_selector(|| "nav-first".into()))
                        .child(target())
                        .child(div().w(px(1.)).h(px(16.)).mx(px(3.)))
                        .child(target().debug_selector(|| "nav-last".into())),
                )
                .child(pill(&self.0, true).debug_selector(|| "downloads".into()).child(target().debug_selector(|| "downloads-target".into())))
                .child(pill(&self.0, true).debug_selector(|| "more".into()))
        }
    }

    #[gpui::test]
    fn the_row_s_circles_are_square_and_its_targets_four_from_the_capsule_s_edge(cx: &mut gpui::TestAppContext) {
        let (_, cx) = cx.add_window_view(|_, _| Row(Theme::flat_dark()));
        cx.run_until_parked();
        let at = |cx: &mut gpui::VisualTestContext, part: &'static str| {
            let b = cx.debug_bounds(part).unwrap_or_else(|| panic!("{part} is drawn"));
            (f32::from(b.origin.x), f32::from(b.origin.y), f32::from(b.size.width), f32::from(b.size.height))
        };
        let (nav, downloads, more) = (at(cx, "nav"), at(cx, "downloads"), at(cx, "more"));
        // One height, one line: nothing is 2 points off its neighbour.
        assert_eq!((nav.3, downloads.3, more.3), (36., 36., 36.));
        assert_eq!((nav.1, downloads.1, more.1), (8., 8., 8.));
        // The circles are 1:1, the two alike.
        assert_eq!((downloads.2, downloads.3), (36., 36.));
        assert_eq!((more.2, more.3), (36., 36.));
        // The capsule: 99 wide, its first and last targets 28 square, 4 from its ends and edges.
        assert_eq!(nav.2, 99.);
        let (first, last) = (at(cx, "nav-first"), at(cx, "nav-last"));
        assert_eq!((first.0 - nav.0, first.1 - nav.1, first.2, first.3), (4., 4., 28., 28.));
        assert_eq!((nav.0 + nav.2 - (last.0 + last.2), last.1 - nav.1, last.2, last.3), (4., 4., 28., 28.));
        // The downloads' target in the circle's middle: concentric with it, 4 all round.
        let target = at(cx, "downloads-target");
        assert_eq!((target.0 - downloads.0, target.1 - downloads.1, target.2, target.3), (4., 4., 28., 28.));
    }

    type Slot<T> = std::rc::Rc<std::cell::RefCell<Option<T>>>;

    /// The address's capsule at rest as `address`, `address_still` and `browser_picture` build
    /// it: its ground's box `w` wide (times `k` in a picture), the row's type, its words through
    /// `centred`. It tells where the capsule and its line were drawn, and what the line says.
    struct Address {
        words: String,
        w: f32,
        k: f32,
        line: Slot<gpui::TextLayout>,
        capsule: Slot<gpui::Bounds<gpui::Pixels>>,
    }

    impl gpui::Render for Address {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let (k, capsule) = (self.k, self.capsule.clone());
            let words = gpui::StyledText::new(self.words.clone());
            *self.line.borrow_mut() = Some(words.layout().clone());
            // The narrow row beside the chat: the arrows, the address taking what is left.
            div().flex().items_center().h(px(NAV * k)).typeset(Type { size: Type::TAB.size * k, line: Type::TAB.line * k, ..Type::TAB }, crate::kit::fonts::UiFont::default()).child(
                div()
                    .relative()
                    .flex()
                    .flex_none()
                    .items_center()
                    .w(px(self.w * k))
                    .h(px(PILL * k))
                    .child(canvas(move |b, _, _| *capsule.borrow_mut() = Some(b), |_, _, _, _| ()).absolute().inset_0())
                    .child(centred(words, gpui::white(), k)),
            )
        }
    }

    /// What the address `w` wide says of `words`, and its line's left and right in the capsule
    /// and the capsule's width, as drawn.
    fn address_drawn(app: &mut gpui::TestAppContext, words: &str, w: f32, k: f32) -> (String, f32, f32, f32) {
        let (line, capsule) = (Slot::default(), Slot::default());
        let handle = app.add_window(|_, _| Address { words: words.to_string(), w, k, line: line.clone(), capsule: capsule.clone() });
        app.simulate_display_frame(handle.into());
        app.run_until_parked();
        let (line, capsule): (gpui::TextLayout, gpui::Bounds<gpui::Pixels>) = (line.borrow().clone().expect("the line is laid out"), capsule.borrow().expect("the capsule is drawn"));
        let at = line.bounds();
        let left = f32::from(at.origin.x - capsule.origin.x);
        (line.text(), left, left + f32::from(at.size.width), f32::from(capsule.size.width))
    }

    /// «ɔ inserisci |»: beside a narrow chat the address is 100 to 160 points wide, less than
    /// «Cerca o inserisci un URL» needs, and a line centred over it lost its letters at both
    /// ends. With room the words stand whole in the capsule's middle; without, they begin 14
    /// from its start and end in "…" 14 before its end. The same in a Panoramica's picture.
    #[test]
    fn the_address_s_words_are_centred_with_room_and_cut_at_their_end_without() {
        let mut app = gpui::TestAppContext::single();
        app.update(crate::app::init_test);
        let words = placeholder_text();
        assert!(words.chars().count() > 12, "the placeholder is a line of words: {words:?}");

        // With room: whole, in the middle, clear of the capsule's ends.
        let (said, left, right, w) = address_drawn(&mut app, words, 480., 1.);
        assert_eq!(said, words);
        assert!(left >= ADDRESS_PAD && ((w - right) - left).abs() <= 1., "centred in {w}: {left} to {right}");
        let whole = right - left;
        assert!(whole > 160. - 2. * ADDRESS_PAD, "the words are wider than a narrow address holds: {whole}");

        // Without: from the field's start, cut at its end with "…", inside the capsule's padding.
        for narrow in [120., 132., 144., 160.] {
            let (said, left, right, w) = address_drawn(&mut app, words, narrow, 1.);
            assert_eq!(w, narrow);
            let kept = said.strip_suffix('…').unwrap_or_else(|| panic!("at {narrow} the words end in …: {said:?}"));
            assert!(!kept.is_empty() && words.starts_with(kept), "at {narrow} they are cut at their end alone, never at their start: {said:?}");
            assert!((left - ADDRESS_PAD).abs() <= 0.5, "at {narrow} they begin where the field does: {left}");
            assert!(right <= w - ADDRESS_PAD + 0.5, "at {narrow} they end inside the capsule: {right} of {w}");
            // The room is used: no more than a letter and the "…" is left empty.
            assert!(right >= w - ADDRESS_PAD - 24., "at {narrow} the words fill the field: {right} of {w}");
        }
        // More room keeps more letters, down to the "…" alone in a field with none.
        let kept = |app: &mut gpui::TestAppContext, w: f32| address_drawn(app, words, w, 1.).0.chars().count();
        assert!(kept(&mut app, 160.) > kept(&mut app, 120.));
        let (said, left, right, w) = address_drawn(&mut app, words, 44., 1.);
        assert!(said.ends_with('…') && left >= ADDRESS_PAD - 0.5 && right <= w - ADDRESS_PAD + 0.5, "a field of {w}: {said:?} {left} to {right}");

        // A host that fits a narrow address is whole and centred there, as it was.
        let (said, left, right, w) = address_drawn(&mut app, "cadrega.ai", 160., 1.);
        assert_eq!(said, "cadrega.ai");
        assert!(left > ADDRESS_PAD && ((w - right) - left).abs() <= 1., "centred in {w}: {left} to {right}");

        // The Panoramica's picture of the row, at its scale: the same rule on its own points.
        let k = 0.5;
        let (said, left, right, w) = address_drawn(&mut app, words, 480., k);
        assert_eq!(said, words);
        assert!(left >= ADDRESS_PAD * k && ((w - right) - left).abs() <= 1., "centred in {w}: {left} to {right}");
        let (said, left, right, w) = address_drawn(&mut app, words, 140., k);
        assert!(said.ends_with('…') && words.starts_with(said.trim_end_matches('…')), "{said:?}");
        assert!((left - ADDRESS_PAD * k).abs() <= 0.5 && right <= w - ADDRESS_PAD * k + 0.5, "in {w}: {left} to {right}");
    }
}
