//! The chrome between home and the Panoramica (PR 6, Fable's «morph GPUI»,
//! .test-data/tab-engine-preview/panoramica-tab-morph.html): every frame of it is a function of
//! the Panoramica's progress `p` alone (0 home, 1 the Panoramica; pano.rs springs it, ω 18 open,
//! ω 24 close), so a gesture scrubbing it, an interruption, a cancel half way, a resize or another
//! window chosen all play from where it is, and the way back is the same film backwards.
//!
//! What it says, along `p`:
//! - the Panoramica's chips (its bar: «+», the tabs' box) fade in where they stand, 15 → 70 %;
//! - the chat's tab of the full view goes with its window and becomes its header, never fading;
//!   at rest the window draws that same label where it landed (`chat_tab_landed`), so its
//!   header is drawn once, by one owner, and never swapped; in Split and Normal-Full the chat's
//!   header is its window's own (`header::picture`), drawn from the first frame;
//! - a tab goes with its window at its window's scale, glued to it, only where nothing can cover
//!   it (`Scene::settle_riders`): its own window, in the grid's first row, whole in the strip at
//!   home, and a way that crosses no other window's page. The one in front fades 15 → 55 %, those
//!   behind 4 → 30 %; a tab that cannot ride fades where it is, 4 → 30 %, cut to the strip;
//! - the pill under the tab in front is drawn once, goes with its tab and fades 0 → 40 %;
//! - the strip's tools («+», the full view, «Esci», the arrow back beside the chat) and its ground
//!   dissolve where they are, 0 → 30 %, pictures only: nothing of them takes a press or is read
//!   out meanwhile; a tab's «×» goes first, 0 → 25 %;
//! - the hairlines 0 → 50 %, the split's divider 0 → 20 %. The Riepilogo rides inside its chat.
//!
//! Drawn over the Panoramica's ground and windows, under its chips: ground → windows → Riepilogo
//! → pill → tabs → tools → chips. The windows' hosted pages are over what GPUI
//! draws: a label never lies over another window's page (`TAB_END`, `settle_riders`). The morph is
//! the way only: at rest (`p` 1) it draws nothing and lays nothing out (`WAY_END`). Under Reduce
//! Motion `p` is at either end at once (pano.rs).
//!
//! The owner's word of 2026-12-03 («only the bar at the top morphs; nothing flies out of the
//! windows», 5abe4f04f) was about labels cut by crossing pages, two headers on one window and a
//! strip laid out at rest; the rules above close those three, and the owner asked for the windows'
//! morph back (2026-12-07).
use crate::motion::{Rect, smooth};

pub const CHIPS: (f32, f32) = (0.15, 0.70);
pub const FRONT: (f32, f32) = (0.15, 0.55);
pub const BEHIND: (f32, f32) = (0.04, 0.30);
pub const PILL: (f32, f32) = (0.0, 0.40);
pub const TOOLS: (f32, f32) = (0.0, 0.30);
pub const HAIRLINE: (f32, f32) = (0.0, 0.50);
pub const DIVIDER: (f32, f32) = (0.0, 0.20);
/// A tab's «×» goes first, 0 → 25 %.
pub const CLOSE: (f32, f32) = (0.0, 0.25);
/// Where the way ends for everything but the chat's tab of the full view: past it nothing of the
/// morph shows, and it is not laid out (shell.rs gates it).
pub const WAY_END: f32 = FRONT.1;
/// Where the chat's tab lands in its window: its header's title, 2 in and 6.5 down (as the
/// prototype's `endX`, `endY`), in the window's own points.
pub const CHAT_END: (f32, f32) = (2., 6.5);
/// Where any other tab lands: riding on its window's top edge, just over it (the prototype has it
/// 1.5 over the window's title; here a window's top is its page, which lies over what GPUI draws,
/// so the label stays over the edge and is never cut by it). From the label's height.
pub fn tab_end(label_h: f32) -> (f32, f32) {
    (0., -(label_h + 2.))
}

/// The samples of the way a tab's ride is checked at, 0 to `WAY_END` by 5 %.
const RIDE_STEPS: usize = 11;

/// `smooth` over `[a, b]` of the way.
pub fn ramp((a, b): (f32, f32), p: f32) -> f32 {
    if b <= a {
        return if p >= b { 1. } else { 0. };
    }
    smooth((p - a) / (b - a))
}

/// What fades out over `range`: 1 at home, 0 past its end.
pub fn out(range: (f32, f32), p: f32) -> f32 {
    1. - ramp(range, p)
}

/// The Panoramica's chips, in place.
pub fn chips(p: f32) -> f32 {
    ramp(CHIPS, p)
}

/// Whether the morph is drawn at `p`: on the way, up to `WAY_END`; to the end when the chat's tab
/// of the full view rides to its window (`full`), which it hands over at rest (`chat_tab_landed`).
pub fn runs(p: f32, full: bool) -> bool {
    p < WAY_END || (full && p < 1.)
}

/// A tab of the strip, by what it is to the morph.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// The full view's chat: becomes its window's header.
    Chat,
    /// The tab in front.
    Front,
    /// A tab behind.
    Behind,
}

impl Role {
    /// Its opacity riding with its window.
    pub fn opacity(self, p: f32) -> f32 {
        match self {
            Role::Chat => 1.,
            Role::Front => out(FRONT, p),
            Role::Behind => out(BEHIND, p),
        }
    }
}

/// A window of the Panoramica as the morph reads it: where it rests at home, where the grid puts
/// it, and where it is drawn this frame when that is on its way between the two (the chat's and
/// the tab in front's, which fly from home; the others grow in where the grid puts them, and a
/// label goes as if its window flew).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Window {
    pub home: Rect,
    pub grid: Rect,
    pub drawn: Option<Rect>,
    /// The band at its top GPUI draws (the chat's header), in its home points: no page there.
    pub head: f32,
    /// Whether the tab of this window rides with it (`Scene::settle_riders`).
    pub rides: bool,
}

impl Window {
    /// A window that stays where it is: a tab with no window of its own.
    pub fn still(at: Rect) -> Window {
        Window { home: at, grid: at, drawn: None, head: 0., rides: false }
    }
    pub fn at(&self, p: f32) -> Rect {
        self.drawn.unwrap_or_else(|| self.home.lerp(self.grid, p))
    }
    /// Its scale at `p`, from its home's width.
    pub fn scale(&self, p: f32) -> f32 {
        self.at(p).w / self.home.w.max(1.)
    }
    /// Where its page may be at `p`, whether it flies from home or grows in its place: a pure
    /// function of the layout (both, under its head band), so the ride is decided once.
    fn pages(&self, p: f32) -> [Rect; 2] {
        let page = |r: Rect| {
            let cut = self.head * r.w / self.home.w.max(1.);
            Rect { y: r.y + cut, h: (r.h - cut).max(0.), ..r }
        };
        [page(self.home.lerp(self.grid, p)), page(self.grid)]
    }
}

/// Whether two boxes overlap (touching is not).
pub fn meets(a: Rect, b: Rect) -> bool {
    a.w > 0. && a.h > 0. && b.w > 0. && b.h > 0. && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/// A label glued to its window: the offset from the window's corner slides from where the strip
/// had it to `end` (in the window's points), and all of it is at the window's scale. At `p` 0 it is
/// exactly where the strip has it, whatever the window.
pub fn glued(label: Rect, window: &Window, end: (f32, f32), p: f32) -> (Rect, f32) {
    let now = window.at(p);
    let k = window.scale(p);
    let lerp = |a: f32, b: f32| a + (b - a) * p.clamp(0., 1.);
    let x = now.x + lerp(label.x - window.home.x, end.0) * k;
    let y = now.y + lerp(label.y - window.home.y, end.1) * k;
    (Rect { x, y, w: label.w * k, h: label.h * k }, k)
}

/// What is drawn of the chrome in one frame of the way, for the drawing and for the checks.
#[derive(Clone, Debug, PartialEq)]
pub enum Part {
    Chips,
    /// The chat's header in its window (Split, Normal-Full): `header::picture`, the window's.
    Header,
    Tab { id: String, role: Role },
    Pill,
    Tool(String),
    Hairline,
    Divider,
    Riepilogo,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Drawn {
    pub part: Part,
    pub rect: Rect,
    pub opacity: f32,
    pub scale: f32,
    /// Whether it takes a press: never, on the way (the Panoramica's windows and chips do).
    pub hit: bool,
}

/// One frame of the way, as drawn.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Record {
    pub p: f32,
    pub items: Vec<Drawn>,
}

impl Record {
    /// The most ink in the top row (`band`, the titlebar's row over the workspace): what makes it
    /// never empty.
    pub fn row_ink(&self, band: Rect) -> f32 {
        self.items.iter().filter(|d| meets(d.rect, band)).map(|d| d.opacity).fold(0., f32::max)
    }
    pub fn pills(&self) -> usize {
        self.items.iter().filter(|d| d.part == Part::Pill && d.opacity > 0.).count()
    }
    #[cfg(test)]
    pub fn find(&self, part: &Part) -> Option<&Drawn> {
        self.items.iter().find(|d| &d.part == part)
    }
    pub fn tab(&self, id: &str) -> Option<&Drawn> {
        self.items.iter().find(|d| matches!(&d.part, Part::Tab { id: t, .. } if t == id))
    }
    #[cfg(test)]
    pub fn hits(&self) -> usize {
        self.items.iter().filter(|d| d.hit).count()
    }
}

/// A tab of the strip at home: its id, what it is, its box in the window, its window.
#[derive(Clone, Debug, PartialEq)]
pub struct Tab {
    pub id: String,
    pub role: Role,
    pub home: Rect,
    pub window: Window,
}

impl Tab {
    /// Whether it goes with its window (the chat's always, to become its header).
    pub fn rides(&self) -> bool {
        self.role == Role::Chat || self.window.rides
    }
    fn end(&self) -> (f32, f32) {
        if self.role == Role::Chat { CHAT_END } else { tab_end(self.home.h) }
    }
}

/// The chrome of the chat in front at home, as the morph moves it: the same for this Mac's chats
/// and a paired Computer's (its strip is laid out by the same code).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Scene {
    /// The titlebar's row over the workspace (the chips' band).
    pub band: Rect,
    pub tabs: Vec<Tab>,
    /// What shows of the scrolling tabs at home (strip.rs `tab_clip`): a tab cut by it stays.
    pub clip: Option<Rect>,
    /// The pill: under which tab, its box at home.
    pub pill: Option<(String, Rect)>,
    pub tools: Vec<(String, Rect)>,
    pub hairlines: Vec<Rect>,
    pub dividers: Vec<Rect>,
    /// The chat's window when its header is its window's own (Split, Normal-Full).
    pub header: Option<Window>,
    /// Already placed with the chat tile, including the crossing's opacity.
    pub riepilogo: Option<(Rect, f32, f32)>,
    /// A chat crossing in: everything of it at the crossing's opacity.
    pub presence: f32,
}

/// The header's height, as the window's top band.
const HEADER: f32 = crate::layout::HEADER;

impl Scene {
    /// Which tabs ride with their windows (the rest fade where they are), decided once from the
    /// layout alone, so the same in every frame of the way: a tab rides when it has a window of its
    /// own (`windows`: id, window, row of the grid), in the grid's first row, whole in the strip at
    /// home, and its label glued to it crosses no other window's page anywhere on the way.
    pub fn settle_riders(&mut self, windows: &[(String, Window, usize)]) {
        let clip = self.clip;
        for i in 0..self.tabs.len() {
            let tab = &self.tabs[i];
            if tab.role == Role::Chat {
                continue;
            }
            let own = windows.iter().find(|(id, _, _)| *id == tab.id);
            let rides = own.is_some_and(|(_, window, row)| {
                let whole = clip.is_none_or(|c| tab.home.x >= c.x - 0.5 && tab.home.x + tab.home.w <= c.x + c.w + 0.5);
                let pure = Window { drawn: None, ..*window };
                *row == 0
                    && whole
                    && (0..=RIDE_STEPS).all(|s| {
                        let p = WAY_END * s as f32 / RIDE_STEPS as f32;
                        let (label, _) = glued(tab.home, &pure, tab.end(), p);
                        windows.iter().filter(|(id, _, _)| *id != tab.id).all(|(_, other, _)| other.pages(p).iter().all(|page| !meets(label, *page)))
                    })
            });
            self.tabs[i].window.rides = rides;
        }
    }

    /// R1 on what this frame draws: a tab riding whose label, or the pill with it, as drawn at
    /// `p` would meet a page on screen other than its own window's (`pages`: the id of the
    /// window of the chat in front it is, none for a chat leaving in a crossing, and its page;
    /// windows on their way out among them) rides no more from this frame on (`grounded`, kept
    /// by the caller for the rest of the way: it never comes back to ride and goes again). What
    /// `settle_riders` decided from the layout misses what moves apart from it: a crossing's
    /// shift, a glide, a chat leaving, a window closing.
    pub fn ground_riders(&mut self, p: f32, pages: &[(Option<String>, Rect)], grounded: &mut Vec<String>) {
        let pill = self.pill.clone();
        for tab in &mut self.tabs {
            if tab.role == Role::Chat || !tab.window.rides {
                continue;
            }
            if !grounded.contains(&tab.id) && tab.role.opacity(p) > 0. {
                let end = tab.end();
                let (label, _) = glued(tab.home, &tab.window, end, p);
                let pill = pill.as_ref().filter(|(id, _)| *id == tab.id).map(|(_, home)| glued(*home, &tab.window, (end.0 + home.x - tab.home.x, end.1 + home.y - tab.home.y), p).0);
                let crosses = |r: Rect| pages.iter().any(|(id, page)| id.as_deref() != Some(tab.id.as_str()) && meets(r, *page));
                if crosses(label) || pill.is_some_and(crosses) {
                    grounded.push(tab.id.clone());
                }
            }
            if grounded.contains(&tab.id) {
                tab.window.rides = false;
            }
        }
    }

    pub fn at(&self, p: f32) -> Record {
        let presence = self.presence;
        let mut items = Vec::new();
        if let Some((rect, scale, opacity)) = self.riepilogo {
            items.push(Drawn { part: Part::Riepilogo, rect, opacity, scale, hit: false });
        }
        if let Some(w) = &self.header {
            let now = w.at(p);
            let k = w.scale(p);
            items.push(Drawn { part: Part::Header, rect: Rect { h: HEADER * k, ..now }, opacity: presence, scale: k, hit: false });
        }
        for d in &self.dividers {
            items.push(Drawn { part: Part::Divider, rect: *d, opacity: out(DIVIDER, p) * presence, scale: 1., hit: false });
        }
        for h in &self.hairlines {
            items.push(Drawn { part: Part::Hairline, rect: *h, opacity: out(HAIRLINE, p) * presence, scale: 1., hit: false });
        }
        // The pill once, under the tab it goes with: with it, or fading with it where it is.
        if let Some((id, home)) = &self.pill
            && let Some(tab) = self.tabs.iter().find(|t| &t.id == id)
        {
            let (rect, k, opacity) = if tab.rides() {
                let end = tab.end();
                let (rect, k) = glued(*home, &tab.window, (end.0 + home.x - tab.home.x, end.1 + home.y - tab.home.y), p);
                (rect, k, out(PILL, p))
            } else {
                (*home, 1., out(BEHIND, p))
            };
            items.push(Drawn { part: Part::Pill, rect, opacity: opacity * presence, scale: k, hit: false });
        }
        for tab in &self.tabs {
            let (rect, k, opacity) = if tab.rides() {
                let (rect, k) = glued(tab.home, &tab.window, tab.end(), p);
                (rect, k, tab.role.opacity(p))
            } else {
                (tab.home, 1., out(BEHIND, p))
            };
            items.push(Drawn { part: Part::Tab { id: tab.id.clone(), role: tab.role }, rect, opacity: opacity * presence, scale: k, hit: false });
        }
        for (id, r) in &self.tools {
            items.push(Drawn { part: Part::Tool(id.clone()), rect: *r, opacity: out(TOOLS, p) * presence, scale: 1., hit: false });
        }
        items.push(Drawn { part: Part::Chips, rect: self.band, opacity: chips(p), scale: 1., hit: p > 0. });
        Record { p, items }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn samples() -> impl Iterator<Item = f32> {
        (0..=24).map(|i| i as f32 / 24.)
    }

    #[test]
    fn the_curves_are_the_prototypes() {
        // The chips: nothing before 15 %, whole at 70 %, in place.
        assert_eq!(chips(0.), 0.);
        assert_eq!(chips(0.15), 0.);
        assert_eq!(chips(0.70), 1.);
        assert!((chips(0.425) - 0.5).abs() < 1e-6);
        // Each fade starts and ends where the brief says.
        for (range, f) in [(FRONT, Role::Front), (BEHIND, Role::Behind)] {
            assert_eq!(f.opacity(range.0), 1.);
            assert_eq!(f.opacity(range.1), 0.);
        }
        for p in samples() {
            assert_eq!(Role::Chat.opacity(p), 1., "the chat's tab never fades");
        }
        assert_eq!(out(PILL, 0.4), 0.);
        assert_eq!(out(TOOLS, 0.3), 0.);
        assert_eq!(out(CLOSE, 0.25), 0.);
        assert_eq!(out(HAIRLINE, 0.5), 0.);
        assert_eq!(out(DIVIDER, 0.2), 0.);
        // Past the way's end nothing but the chat's tab of the full view is drawn.
        assert_eq!(WAY_END, FRONT.1);
        for range in [FRONT, BEHIND, PILL, TOOLS, CLOSE, HAIRLINE, DIVIDER] {
            assert_eq!(out(range, WAY_END), 0., "{range:?} gone by the way's end");
        }
        assert!(runs(0.5, false) && !runs(WAY_END, false) && runs(0.99, true) && !runs(1., true) && !runs(1., false));
    }

    #[test]
    fn a_glued_label_starts_where_the_strip_has_it_and_ends_on_its_window() {
        let window = Window { home: Rect { x: 600., y: 50., w: 800., h: 800. }, grid: Rect { x: 700., y: 100., w: 320., h: 320. }, drawn: None, head: 0., rides: true };
        let label = Rect { x: 620., y: 6., w: 200., h: 37. };
        let (at0, k0) = glued(label, &window, tab_end(37.), 0.);
        assert_eq!((at0, k0), (label, 1.));
        let (at1, k1) = glued(label, &window, tab_end(37.), 1.);
        assert!((k1 - 0.4).abs() < 1e-6);
        assert!((at1.x - 700.).abs() < 1e-3 && (at1.y - (100. - 39. * 0.4)).abs() < 1e-3, "{at1:?}");
        assert!(at1.y + at1.h <= 100. + 1e-3, "over its window's top, never on its page");
        // Drawn where its window is drawn (a crossing's shift, a glide).
        let shifted = Window { drawn: Some(Rect { x: 640., ..window.home.lerp(window.grid, 0.5) }), ..window };
        let (half, _) = glued(label, &shifted, tab_end(37.), 0.5);
        let (plain, _) = glued(label, &window, tab_end(37.), 0.5);
        assert!(half.x < plain.x);
    }

    /// A strip of three tabs in Split, by its owner's ids: this Mac's (`t1`) or a paired
    /// Computer's (`tab@…`). Laid out by the same code, it is the same scene.
    fn split_scene(prefix: &str) -> (Scene, Vec<(String, Window, usize)>) {
        let body = Rect { x: 760., y: 50., w: 680., h: 850. };
        let grid = |i: f32| Rect { x: 300. + 300. * i, y: 120., w: 260., h: 325. };
        let chat = Window { home: Rect { x: 300., y: 0., w: 460., h: 900. }, grid: Rect { x: 40., y: 120., w: 230., h: 450. }, drawn: None, head: HEADER, rides: false };
        let window = |i: usize| Window { home: body, grid: grid(i as f32 + 1.), drawn: None, head: 0., rides: false };
        let tab = |i: usize, role: Role| Tab { id: format!("{prefix}{i}"), role, home: Rect { x: 770. + 140. * i as f32, y: 6., w: 136., h: 37. }, window: window(i) };
        let mut scene = Scene {
            band: Rect { x: 300., y: 0., w: 1140., h: 50. },
            tabs: vec![tab(0, Role::Front), tab(1, Role::Behind), tab(2, Role::Behind)],
            clip: Some(Rect { x: 770., y: 0., w: 600., h: 50. }),
            pill: Some((format!("{prefix}0"), Rect { x: 770., y: 6., w: 136., h: 37. })),
            tools: vec![("add".into(), Rect { x: 1190., y: 9., w: 32., h: 32. })],
            hairlines: vec![Rect { x: 300., y: 49., w: 460., h: 1. }],
            dividers: vec![Rect { x: 760., y: 0., w: 1., h: 900. }],
            header: Some(chat),
            riepilogo: None,
            presence: 1.,
        };
        let windows: Vec<_> = std::iter::once(("chat".to_string(), chat, 0)).chain((0..3).map(|i| (format!("{prefix}{i}"), window(i), 0))).collect();
        scene.settle_riders(&windows);
        (scene, windows)
    }

    #[test]
    fn a_paired_computers_strip_morphs_as_this_macs() {
        let ((here, _), (there, _)) = (split_scene("t"), split_scene("tab@K/m1/"));
        for p in samples() {
            let (a, b) = (here.at(p), there.at(p));
            assert_eq!(a.items.len(), b.items.len());
            for (x, y) in a.items.iter().zip(&b.items) {
                assert_eq!((x.rect, x.opacity, x.scale, x.hit), (y.rect, y.opacity, y.scale, y.hit), "at p {p}");
            }
            assert!(a.row_ink(here.band) >= 0.3, "never an empty row at p {p}");
            assert!(a.pills() <= 1);
        }
        assert!(here.tabs.iter().all(|t| t.window.rides) && there.tabs.iter().all(|t| t.window.rides), "the first row's tabs ride");
    }

    #[test]
    fn a_chat_crossing_in_brings_its_chrome_at_its_opacity_the_chips_stay() {
        let (mut scene, _) = split_scene("t");
        for coming in [0., 0.4, 1.] {
            scene.presence = coming;
            let r = scene.at(0.9);
            assert_eq!(r.find(&Part::Chips).unwrap().opacity, chips(0.9));
            assert_eq!(r.find(&Part::Header).unwrap().opacity, coming);
        }
    }

    /// Whether any tab or pill but the chat's is drawn, at `p`, over a window not its own.
    fn crossed(scene: &Scene, windows: &[(String, Window, usize)], p: f32) -> Option<String> {
        let r = scene.at(p);
        let pill_of = scene.pill.as_ref().map(|(id, _)| id.clone());
        r.items.iter().filter(|d| d.opacity > 0.001).find_map(|d| {
            let owner = match &d.part {
                Part::Tab { id, role } if *role != Role::Chat => id.clone(),
                Part::Pill if pill_of.as_deref() != Some("chat") => pill_of.clone()?,
                _ => return None,
            };
            windows
                .iter()
                .filter(|(id, _, _)| *id != owner)
                .find(|(_, w, _)| w.pages(p).iter().any(|page| meets(d.rect, *page)))
                .map(|(id, _, _)| format!("{:?} over {id} at {p}", d.part))
        })
    }

    #[test]
    fn a_tab_rides_only_where_no_page_can_cover_it() {
        // The first row rides.
        let (scene, windows) = split_scene("t");
        assert!(scene.tabs.iter().all(|t| t.window.rides));
        // A second row: its tab fades where it is.
        let (mut two, mut windows2) = split_scene("t");
        windows2[3].2 = 1;
        windows2[3].1.grid = Rect { x: 600., y: 470., w: 260., h: 325. };
        two.tabs[2].window = windows2[3].1;
        two.settle_riders(&windows2);
        assert!(two.tabs[0].window.rides && two.tabs[1].window.rides && !two.tabs[2].window.rides, "the second row's tab stays");
        // A way across another window's page: the tab stays.
        let (mut across, mut windows3) = split_scene("t");
        windows3[1].1.grid = Rect { x: 40., y: 470., w: 260., h: 325. };
        across.tabs[0].window = windows3[1].1;
        across.settle_riders(&windows3);
        assert!(!across.tabs[0].window.rides, "its way crosses the chat's page");
        // Cut by the strip's view at home (scrolled): the tab stays.
        let (mut cut, windows4) = split_scene("t");
        cut.clip = Some(Rect { x: 770., y: 0., w: 300., h: 50. });
        cut.settle_riders(&windows4);
        assert!(cut.tabs[0].window.rides && cut.tabs[1].window.rides && !cut.tabs[2].window.rides, "the tab cut at home stays");
        // A tab with no window of its own (a paired chat's Subagenti) stays.
        let (mut lone, windows5) = split_scene("t");
        lone.settle_riders(&windows5[..3]);
        assert!(!lone.tabs[2].window.rides);
        // In every case, nothing but the chat's tab is ever over another window's page.
        for (s, w) in [(&scene, &windows), (&two, &windows2), (&across, &windows3), (&cut, &windows4), (&lone, &windows5)] {
            for p in samples() {
                assert_eq!(crossed(s, w, p), None);
            }
            // A tab that stays is where it is, fading with those behind.
            for t in s.tabs.iter().filter(|t| !t.window.rides) {
                for p in samples() {
                    let d = s.at(p);
                    let d = d.tab(&t.id).unwrap();
                    assert_eq!((d.rect, d.opacity), (t.home, out(BEHIND, p)));
                }
            }
        }
        // The pill goes with its tab, or stays with it.
        let pill = |s: &Scene, p: f32| s.at(p).find(&Part::Pill).map(|d| d.rect);
        assert_eq!(pill(&across, 0.3), Some(across.pill.as_ref().unwrap().1));
        assert_ne!(pill(&scene, 0.3), Some(scene.pill.as_ref().unwrap().1));
    }

    /// R1 checked on what is drawn: a chat leaving in a crossing (or a window closing) whose
    /// page comes under a riding tab's label, or under its pill, grounds that tab from that frame
    /// on, before either is drawn over it; its own window's page never does.
    #[test]
    fn a_page_on_screen_under_a_riding_label_or_pill_grounds_it() {
        let (mut scene, _) = split_scene("t");
        // The pill as a line under its tab.
        scene.pill = Some(("t0".into(), Rect { x: 770., y: 45., w: 136., h: 3. }));
        // On the way, every label and the pill still showing.
        let p = 0.2;
        assert!(Role::Behind.opacity(p) > 0. && out(PILL, p) > 0.);
        let drawn = |s: &Scene, id: &str| s.at(p).tab(id).unwrap().rect;
        let pill = |s: &Scene| s.at(p).find(&Part::Pill).unwrap().rect;
        // Nothing on screen but their own windows: all ride.
        let own: Vec<(Option<String>, Rect)> = scene.tabs.iter().map(|t| (Some(t.id.clone()), t.window.at(p))).collect();
        let mut grounded = Vec::new();
        let mut free = scene.clone();
        free.ground_riders(p, &own, &mut grounded);
        assert!(grounded.is_empty() && free.tabs.iter().all(|t| t.window.rides));
        // A leaving chat's page under t1's label: t1 stays, from now on; the others ride.
        let leaving_page = vec![(None, drawn(&scene, "t1"))];
        let mut leaving = scene.clone();
        leaving.ground_riders(p, &leaving_page, &mut grounded);
        assert_eq!(grounded, vec!["t1".to_string()]);
        assert!(leaving.tabs[0].window.rides && !leaving.tabs[1].window.rides && leaving.tabs[2].window.rides);
        assert_eq!(leaving.at(p).tab("t1").unwrap().rect, leaving.tabs[1].home, "where it is at home");
        let mut next = scene.clone();
        next.ground_riders(p + 0.01, &[], &mut grounded);
        assert!(!next.tabs[1].window.rides, "kept for the rest of the way");
        // Another window's page (one closing) under the pill alone: its tab and the pill stay.
        let under = pill(&scene);
        assert!(!meets(under, drawn(&scene, "t0")), "the pill alone");
        let closing_page = vec![(Some("t2".to_string()), under)];
        let mut grounded = Vec::new();
        let mut closing = scene.clone();
        closing.ground_riders(p, &closing_page, &mut grounded);
        assert_eq!(grounded, vec!["t0".to_string()]);
        assert_eq!(pill(&closing), closing.pill.as_ref().unwrap().1, "the pill stays with its tab");
        // In every case nothing riding is drawn over a page on screen.
        for (s, pages) in [(&leaving, &leaving_page), (&closing, &closing_page)] {
            let r = s.at(p);
            for tab in s.tabs.iter().filter(|t| t.rides()) {
                let label = r.tab(&tab.id).unwrap().rect;
                assert!(pages.iter().all(|(_, page)| !meets(label, *page)), "{} over a page", tab.id);
                if s.pill.as_ref().is_some_and(|(id, _)| *id == tab.id) {
                    assert!(pages.iter().all(|(_, page)| !meets(r.find(&Part::Pill).unwrap().rect, *page)), "the pill over a page");
                }
            }
        }
    }

    #[test]
    fn the_film_backwards_is_the_same_film() {
        let (scene, _) = split_scene("t");
        let forth: Vec<Record> = samples().map(|p| scene.at(p)).collect();
        let mut back: Vec<Record> = samples().collect::<Vec<_>>().into_iter().rev().map(|p| scene.at(p)).collect();
        back.reverse();
        assert_eq!(forth, back);
        // Riders are decided by the layout alone: settled again, the same.
        let (mut again, windows) = split_scene("t");
        again.settle_riders(&windows);
        assert_eq!(again, scene);
    }
}
