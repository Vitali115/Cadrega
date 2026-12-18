//! The sub-agents' marks in their account's colour (Settings › Providers, «Sub-agents in their
//! account's colour», `appearance.providers.subagentTint`): the web build's agentShades.ts and
//! agentTintWatch.ts, ported with the same numbers. The shapes stay as their ids draw them; only
//! the colour follows the account a chat runs on. Off, nothing is computed and the marks are as
//! they were. On, the shades of each colour are computed once, when the switch, the accounts'
//! colours or the accounts change (`AgentTints::new`), never at a frame. The fixture
//! `agent-shades.json` is written from the TypeScript (agentShades.test.ts) and read here.
use cadrega_core_client::{ModelCatalog, ProviderOrder};
use std::collections::HashMap;
use std::sync::Arc;

/// One of the twelve shades: a pixel creature's colour, and a shape's gradient.
#[derive(Clone, Debug, PartialEq)]
pub struct Shade {
    pub fill: String,
    pub from: String,
    pub to: String,
}

/// An account's twelve shades, for each theme, and the centre each shape's shade wears.
#[derive(Clone, Debug, PartialEq)]
pub struct Tones {
    dark: Vec<(Shade, &'static str)>,
    light: Vec<(Shade, &'static str)>,
}

impl Tones {
    /// Made once, when the switch or an account's colour changes (native.rs `follow_tint`).
    pub fn new(base: &str, light_base: &str) -> Tones {
        let inked = |all: Vec<Shade>| all.into_iter().map(|s| { let ink = dot_ink(&s); (s, ink) }).collect();
        Tones { dark: inked(shades(base, false)), light: inked(shades(light_base, true)) }
    }

    fn at(&self, index: usize, light: bool) -> &(Shade, &'static str) {
        let all = if light { &self.light } else { &self.dark };
        &all[index % all.len()]
    }

    /// The shade of the mark coloured `index` (the twelve colours its id picks, avatar.rs).
    pub fn shade(&self, index: usize, light: bool) -> &Shade {
        &self.at(index, light).0
    }

    /// The centre of a shape in that shade (`dot_ink`).
    pub fn ink(&self, index: usize, light: bool) -> &'static str {
        self.at(index, light).1
    }
}

/// The centre of a shape in its account's shades: white as ever, but dark where white is under
/// `DOT_CONTRAST` against the shade (the middle of its gradient, where the centre sits): Graphite
/// always, and the lightest shades of the others in the dark theme. The web's rule
/// (agentShades.ts `DOT`, `dotInk`): agent-shades.json carries it, and the tests hold these
/// values and every shade's centre to it.
pub fn dot_ink(shade: &Shade) -> &'static str {
    let middle = (luminance(&shade.from) + luminance(&shade.to)) / 2.;
    if 1.05 / (middle + 0.05) < DOT_CONTRAST { DOT_DARK } else { DOT_LIGHT }
}
/// The least contrast white keeps against the shape under it, and the centres.
pub const DOT_CONTRAST: f64 = 1.6;
pub const DOT_DARK: &str = "#141414";
pub const DOT_LIGHT: &str = "#fff";

/// The grounds the marks sit on, and the contrast a shade keeps against them (WCAG 1.4.11).
const PAGE_DARK: &str = "#141414";
const PAGE_LIGHT: &str = "#ffffff";
const MIN_CONTRAST: f64 = 3.;

/// providers.ts `PRESETS`: an account's colour, its mark in the dark theme and in the light one.
pub struct Preset {
    pub id: &'static str,
    pub mark: &'static str,
    pub light_mark: &'static str,
}
pub const PRESETS: [Preset; 11] = [
    Preset { id: "violet", mark: "#838aff", light_mark: "#5d56d8" },
    Preset { id: "blue", mark: "#459cff", light_mark: "#1f6fe0" },
    Preset { id: "aqua", mark: "#3fbfce", light_mark: "#13808f" },
    Preset { id: "green", mark: "#5cc38d", light_mark: "#268250" },
    Preset { id: "sage", mark: "#b6bebc", light_mark: "#414947" },
    Preset { id: "amber", mark: "#e2a543", light_mark: "#a26a12" },
    // Mistral Vibe's own: the orange stripe of its logo, burnt deeper for the light page.
    Preset { id: "mistral", mark: "#ff8205", light_mark: "#c94f00" },
    Preset { id: "terracotta", mark: "#c6785c", light_mark: "#b0603f" },
    Preset { id: "coral", mark: "#ef7262", light_mark: "#c4452f" },
    Preset { id: "pink", mark: "#e67daa", light_mark: "#bb4079" },
    Preset { id: "graphite", mark: "#f5f5f5", light_mark: "#0a0a0a" },
];
const CODEX_PRESET: &str = "violet";
const CLAUDE_PRESET: &str = "terracotta";
const ANTIGRAVITY_PRESET: &str = "amber";
/// The order new accounts take the free colours in.
const AUTO: [&str; 10] = ["violet", "aqua", "pink", "green", "amber", "coral", "blue", "sage", "terracotta", "graphite"];
/// The adapters in their default order (providers.ts `ADAPTERS`).
const ADAPTERS: [&str; 8] = ["claude", "codex", "grok", "meta", "antigravity", "opencode", "mistral", "demo"];

fn preset_by_id(id: Option<&str>) -> Option<&'static Preset> {
    let id = id?;
    PRESETS.iter().find(|p| p.id == id)
}

/// Providers whose sub-agents have a palette of their own (providers.ts `OWN_AGENT_PALETTE`):
/// OpenCode's twelve graphite creatures and Mistral Vibe's cats in their twelve coats (avatar.rs).
/// With the switch on they take the shades of a colour the person chose for the account, never
/// those of their provider's own preset, so `native_preset` names none for them.
const OWN_AGENT_PALETTE: [&str; 2] = ["opencode", "mistral"];

/// The colour a provider's sub-agents wear where nobody chose one (providers.ts `agentPreset`,
/// `NATIVE_PRESETS`). Never OpenCode's nor Mistral Vibe's (`OWN_AGENT_PALETTE`): with no colour
/// chosen their sub-agents keep their own palette, switch on or off. Graphite's preset (`#f5f5f5`)
/// would flatten OpenCode's twelve shades into plain greys (w9-opencode-creatures §5), and the
/// shades of Mistral's own orange would dye every cat one colour, its black, white and yellow
/// cats gone.
fn native_preset(provider: &str) -> Option<&'static Preset> {
    preset_by_id(Some(match provider {
        "codex" => CODEX_PRESET,
        "claude" => CLAUDE_PRESET,
        "antigravity" => ANTIGRAVITY_PRESET,
        "grok" => "graphite",
        "meta" => "blue",
        "demo" => "sage",
        _ => return None,
    }))
}

// ── agentShades.ts ───────────────────────────────────────────────────────────────────────────

fn clamp(l: f64) -> f64 {
    l.clamp(0.03, 0.97)
}

fn hex_to_hsl(hex: &str) -> (f64, f64, f64) {
    let n = u32::from_str_radix(hex.get(1..7).unwrap_or("000000"), 16).unwrap_or(0);
    let (r, g, b) = (((n >> 16) & 255) as f64 / 255., ((n >> 8) & 255) as f64 / 255., (n & 255) as f64 / 255.);
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let l = (max + min) / 2.;
    let d = max - min;
    let s = if d == 0. { 0. } else { d / (1. - (2. * l - 1.).abs()) };
    // JavaScript's `%` keeps the dividend's sign, as Rust's does.
    let h = if d == 0. {
        0.
    } else if max == r {
        ((g - b) / d) % 6.
    } else if max == g {
        (b - r) / d + 2.
    } else {
        (r - g) / d + 4.
    };
    ((h * 60. + 360.) % 360., s, l)
}

fn hsl_to_hex(h: f64, s: f64, l: f64) -> String {
    let k = |n: f64| (n + h / 30.) % 12.;
    let a = s * l.min(1. - l);
    let f = |n: f64| l - a * (-1f64).max((k(n) - 3.).min(9. - k(n)).min(1.));
    // `Math.round` of a value in [0, 255]: halves up, as `round` does for positives.
    let byte = |c: f64| (c.clamp(0., 1.) * 255.).round() as u8;
    format!("#{:02x}{:02x}{:02x}", byte(f(0.)), byte(f(8.)), byte(f(4.)))
}

/// Relative luminance (WCAG 2).
pub fn luminance(hex: &str) -> f64 {
    let n = u32::from_str_radix(hex.get(1..7).unwrap_or("000000"), 16).unwrap_or(0);
    let lin = |c: u32| {
        let v = c as f64 / 255.;
        if v <= 0.03928 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
}

/// The contrast ratio of two colours, 1 to 21.
pub fn contrast(a: &str, b: &str) -> f64 {
    let (x, y) = (luminance(a), luminance(b));
    (x.max(y) + 0.05) / (x.min(y) + 0.05)
}

/// A colour in OKLab (Björn Ottosson's), whose distances follow how far apart colours look.
fn oklab(hex: &str) -> [f64; 3] {
    let n = u32::from_str_radix(hex.get(1..7).unwrap_or("000000"), 16).unwrap_or(0);
    let lin = |c: u32| {
        let v = c as f64 / 255.;
        if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    };
    let (r, g, b) = (lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255));
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ]
}

/// How far apart two colours look (agentShades.ts `apart`): their distance in OKLab, 0 for one
/// colour, about 0.02 where a difference starts to show, past 0.1 for two plainly different
/// ones. A Mistral cat's bell keeps its gold only on a coat this far from it (avatar.rs).
pub fn apart(a: &str, b: &str) -> f64 {
    let (x, y) = (oklab(a), oklab(b));
    ((x[0] - y[0]).powi(2) + (x[1] - y[1]).powi(2) + (x[2] - y[2]).powi(2)).sqrt()
}

/// Each shade's step from the account's colour: lightness, and hue in degrees.
const LIGHTNESS: [f64; 12] = [0., 0.1, -0.08, 0.16, -0.14, 0.05, 0.2, -0.04, 0.12, -0.11, 0.08, -0.16];
const HUE: [f64; 12] = [0., 8., -8., 14., -6., -14., 4., 10., -10., 6., -4., 12.];

/// The twelve shades of `base` (the account's mark colour in that theme): a shade too close to
/// the page is lightened (dark theme) or deepened (light theme) until its colour and both ends
/// of its gradient reach 3:1.
pub fn shades(base: &str, light: bool) -> Vec<Shade> {
    let (h, s, l) = hex_to_hsl(base);
    let page = if light { PAGE_LIGHT } else { PAGE_DARK };
    let step = if light { -0.02 } else { 0.02 };
    LIGHTNESS
        .iter()
        .zip(HUE)
        .map(|(dl, dh)| {
            let hue = (h + dh + 360.) % 360.;
            let make = |lightness: f64| Shade {
                fill: hsl_to_hex(hue, s, clamp(lightness)),
                from: hsl_to_hex(hue, s, clamp(lightness + if light { 0.05 } else { 0.07 })),
                to: hsl_to_hex(hue, (s * 1.05).min(1.), clamp(lightness - 0.06)),
            };
            let low = |x: &Shade| contrast(&x.fill, page).min(contrast(&x.from, page)).min(contrast(&x.to, page)) < MIN_CONTRAST;
            let mut lightness = clamp(l + dl);
            let mut shade = make(lightness);
            let mut k = 0;
            while k < 60 && low(&shade) {
                lightness = clamp(lightness + step);
                shade = make(lightness);
                k += 1;
            }
            shade
        })
        .collect()
}

// ── agentTintWatch.ts and providers.ts `providerEntries` ─────────────────────────────────────

/// The accounts the catalogue knows (its accounts, the accounts of its models, the providers
/// with an error), as providers.ts lists them, and the colour each wears.
pub fn account_presets(catalog: &ModelCatalog, prefs: &ProviderOrder) -> HashMap<String, &'static str> {
    let mut found: Vec<(String, String)> = Vec::new();
    let mut add = |id: String, provider: String| {
        if !found.iter().any(|(i, _)| *i == id) {
            found.push((id, provider));
        }
    };
    for account in &catalog.accounts {
        let Some(id) = account.get("id").and_then(|v| v.as_str()) else { continue };
        let provider = account.get("provider").and_then(|v| v.as_str()).unwrap_or("codex");
        add(id.to_string(), provider.to_string());
    }
    for m in &catalog.models {
        let provider = provider_name(&m.provider);
        add(m.provider_instance_id.clone().unwrap_or_else(|| format!("{provider}:default")), provider);
    }
    for provider in catalog.errors.keys().filter(|p| *p != "codex") {
        add(format!("{provider}:default"), provider.clone());
    }
    let rank = |p: &str| ADAPTERS.iter().position(|a| *a == p).unwrap_or(ADAPTERS.len());
    // A stable sort, as JavaScript's.
    let mut by_default = found.clone();
    by_default.sort_by_key(|(_, p)| rank(p));
    let valid = |id: &str| prefs.colors.get(id).and_then(|c| preset_by_id(Some(c))).map(|p| p.id);
    let mut taken: Vec<&'static str> = found.iter().filter(|(_, p)| p == "codex" || p == "claude").filter_map(|(id, _)| valid(id)).collect();
    let mut out: HashMap<String, &'static str> = HashMap::new();
    for kind in ["codex", "claude"] {
        for (id, _) in by_default.iter().filter(|(_, p)| p == kind) {
            let preset = match valid(id) {
                Some(p) => p,
                None => {
                    let p = if id == "claude:default" {
                        CLAUDE_PRESET
                    } else if id == "codex:default" && !taken.contains(&CODEX_PRESET) {
                        CODEX_PRESET
                    } else {
                        AUTO.iter().copied().find(|p| !taken.contains(p)).unwrap_or(CODEX_PRESET)
                    };
                    taken.push(p);
                    p
                }
            };
            out.insert(id.clone(), preset);
        }
    }
    for (id, provider) in &found {
        if provider == "antigravity" {
            out.insert(id.clone(), valid(id).unwrap_or(ANTIGRAVITY_PRESET));
        } else if OWN_AGENT_PALETTE.contains(&provider.as_str()) {
            // OpenCode, Mistral Vibe: the colour the person chose for it, else none
            // (`native_preset`), its sub-agents in their own palette.
            if let Some(p) = valid(id) {
                out.insert(id.clone(), p);
            }
        } else if !out.contains_key(id)
            && let Some(p) = native_preset(provider)
        {
            out.insert(id.clone(), p.id);
        }
    }
    out
}

fn provider_name(p: &cadrega_core_client::Provider) -> String {
    serde_json::to_value(p).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()
}

/// The shades for this window's marks while the switch is on: each account's colour, and each
/// colour's shades, computed once.
#[derive(Debug, Default)]
pub struct AgentTints {
    colours: HashMap<String, &'static str>,
    tones: HashMap<&'static str, Arc<Tones>>,
}

impl AgentTints {
    pub fn new(catalog: Option<&ModelCatalog>, prefs: &ProviderOrder) -> AgentTints {
        let colours = catalog.map(|c| account_presets(c, prefs)).unwrap_or_default();
        let tones = PRESETS.iter().map(|p| (p.id, Arc::new(Tones::new(p.mark, p.light_mark)))).collect();
        AgentTints { colours, tones }
    }

    /// The shades of the account a chat runs on: its own (`provider`, `instance`), else the
    /// provider's default account; the provider's own colour where the account has none.
    pub fn tones_for(&self, chat: Option<(&str, Option<&str>)>, provider: &str) -> Option<Arc<Tones>> {
        let kind = chat.map_or(provider, |(p, _)| p);
        if kind.is_empty() {
            return None;
        }
        let id = match chat {
            Some((_, Some(instance))) => instance.to_string(),
            Some((p, None)) => format!("{p}:default"),
            None => format!("{kind}:default"),
        };
        let preset = self.colours.get(&id).and_then(|c| preset_by_id(Some(c))).or_else(|| native_preset(kind))?;
        self.tones.get(preset.id).cloned()
    }
}

/// What the native timeline keeps to follow the switch (native.rs `follow_tint`): the shades
/// made for the person's choices and the catalog last read, and which catalog it asked for. At a
/// frame where neither the choices nor the accounts changed it compares, by reference, and
/// clones nothing; the shades are made only when one of them changed.
#[derive(Default)]
pub struct TintFollow {
    pub tints: Option<Arc<AgentTints>>,
    tinted_for: Option<(ProviderOrder, u64)>,
    catalog: Option<ModelCatalog>,
    catalog_rev: u64,
    catalog_for: Option<(ProviderOrder, u64)>,
    asked: u64,
}

impl TintFollow {
    /// One frame: `prefs` the person's choices while the switch is on (None: off), `accounts`
    /// the accounts' revision, `can_ask` whether a catalog can be asked for now. Answers whether
    /// the marks are to be laid out again, and the number of a catalog to ask for when the
    /// choices or the accounts changed (`answered` takes it).
    pub fn frame(&mut self, prefs: Option<&ProviderOrder>, accounts: u64, can_ask: bool) -> (bool, Option<u64>) {
        let Some(prefs) = prefs else {
            let was = self.tints.take().is_some();
            if was {
                self.tinted_for = None;
            }
            return (was, None);
        };
        let mut ask = None;
        if can_ask && !self.catalog_for.as_ref().is_some_and(|(p, r)| p == prefs && *r == accounts) {
            self.catalog_for = Some((prefs.clone(), accounts));
            self.asked += 1;
            ask = Some(self.asked);
        }
        let made = self.tinted_for.as_ref().is_some_and(|(p, r)| p == prefs && *r == self.catalog_rev);
        if !made {
            self.tints = Some(Arc::new(AgentTints::new(self.catalog.as_ref(), prefs)));
            self.tinted_for = Some((prefs.clone(), self.catalog_rev));
        }
        (!made, ask)
    }

    /// The catalog asked for as `asked` came: kept only if it is the one asked for last, so an
    /// older answer never stands over a newer one. Answers whether it was kept.
    pub fn answered(&mut self, asked: u64, catalog: ModelCatalog) -> bool {
        if asked != self.asked {
            return false;
        }
        self.catalog = Some(catalog);
        self.catalog_rev += 1;
        true
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Written from the TypeScript by apps/renderer/src/agentShades.test.ts.
    const FIXTURE: &str = include_str!("agent-shades.json");

    #[test]
    fn the_shades_are_the_web_build_s_to_the_digit() {
        let fixture: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
        let cases = fixture["shades"].as_array().unwrap();
        assert!(cases.len() >= 20);
        for case in cases {
            let base = case["base"].as_str().unwrap();
            let light = case["mode"] == "light";
            let ours = shades(base, light);
            let theirs: Vec<Shade> = case["shades"].as_array().unwrap().iter().map(|s| Shade { fill: s["fill"].as_str().unwrap().into(), from: s["from"].as_str().unwrap().into(), to: s["to"].as_str().unwrap().into() }).collect();
            assert_eq!(ours, theirs, "{base} {}", case["mode"]);
        }
    }

    /// How many times the current thread allocates, for the frame proof below (a counting
    /// allocator for the test binary; other threads' allocations are not counted). The test
    /// binary's only one: keyboard.rs's proof counts with it too.
    pub(crate) mod counting {
        use std::alloc::{GlobalAlloc, Layout, System};
        use std::cell::Cell;
        thread_local! {
            static COUNT: Cell<Option<usize>> = const { Cell::new(None) };
        }
        fn note() {
            let _ = COUNT.try_with(|c| {
                if let Some(n) = c.get() {
                    c.set(Some(n + 1));
                }
            });
        }
        pub struct Counting;
        // SAFETY: every call is System's, counted on the way.
        unsafe impl GlobalAlloc for Counting {
            unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
                note();
                unsafe { System.alloc(layout) }
            }
            unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
                note();
                unsafe { System.alloc_zeroed(layout) }
            }
            unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
                note();
                unsafe { System.realloc(ptr, layout, size) }
            }
            unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
                unsafe { System.dealloc(ptr, layout) }
            }
        }
        #[global_allocator]
        static ALLOCATOR: Counting = Counting;
        pub fn allocations(f: impl FnOnce()) -> usize {
            COUNT.with(|c| c.set(Some(0)));
            f();
            COUNT.with(|c| c.replace(None)).unwrap_or(0)
        }
    }

    // Sol's review of 6d1db0b3 (review-tests/native-review.generated.rs): with the switch on and
    // ten accounts, a frame where nothing changed cloned the person's choices twice (64
    // allocations). Adapted: the state is `TintFollow`, which native.rs `follow_tint` now drives,
    // where the harness copied `follow_tint` onto a stand-in timeline; the allocator counts this
    // thread only, as the shell's tests run side by side.
    #[test]
    fn an_unchanged_tinted_frame_should_allocate_nothing() {
        let mut a: cadrega_core_client::Appearance = serde_json::from_str("{}").unwrap();
        a.providers.subagent_tint = true;
        for n in 0..10 {
            a.providers.colors.insert(format!("codex:account-{n}"), "green".into());
            a.providers.order.push(format!("codex:account-{n}"));
        }
        let mut follow = TintFollow::default();
        // The first frame asks for the catalog and makes the shades.
        let (relaid, ask) = follow.frame(Some(&a.providers), 1, true);
        assert!(relaid && ask == Some(1));
        let n = counting::allocations(|| {
            let (relaid, ask) = follow.frame(Some(&a.providers), 1, true);
            assert!(!relaid && ask.is_none());
        });
        assert_eq!(n, 0, "unchanged frame allocates {n} times while cloning provider settings");
        // The accounts change: asked again; the person's colours change: made again.
        assert_eq!(follow.frame(Some(&a.providers), 2, true).1, Some(2));
        a.providers.colors.insert("codex:account-0".into(), "pink".into());
        assert_eq!(follow.frame(Some(&a.providers), 2, true), (true, Some(3)));
        // Off: let go of, laid out again once.
        assert_eq!(follow.frame(None, 2, true), (true, None));
        assert_eq!(follow.frame(None, 2, true), (false, None));
    }

    #[test]
    fn an_older_catalog_never_stands_over_a_newer_one() {
        let prefs = ProviderOrder { subagent_tint: true, ..Default::default() };
        let mut follow = TintFollow::default();
        follow.frame(Some(&prefs), 1, true);
        follow.frame(Some(&prefs), 2, true);
        let catalog = |id: &str| -> ModelCatalog { serde_json::from_value(serde_json::json!({ "models": [], "accounts": [{ "id": id, "provider": "codex" }] })).unwrap() };
        assert!(follow.answered(2, catalog("codex:new")));
        assert!(!follow.answered(1, catalog("codex:old")), "the answer to the first ask came late");
        // The shades are made again from the newer one, once.
        assert!(follow.frame(Some(&prefs), 2, true).0);
        assert!(!follow.frame(Some(&prefs), 2, true).0);
        // No client yet: nothing asked, asked once one is there.
        let mut alone = TintFollow::default();
        assert_eq!(alone.frame(Some(&prefs), 1, false).1, None);
        assert_eq!(alone.frame(Some(&prefs), 1, true).1, Some(1));
    }

    // Sol's review of 6d1db0b3 (review-tests/native-review.generated.rs): 160 more colours, and
    // accounts past the ten colours, of an unknown provider, coloured outside the palette or
    // removed, as the web gives them. Adapted: the cases are agent-shades.json's `review`,
    // written by agentShades.test.ts with Sol's generator, where the harness read its own file.
    #[test]
    fn extra_colours_unknown_accounts_and_removed_accounts_match_the_web() {
        let fixture: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
        let f = &fixture["review"];
        assert_eq!(f["shades"].as_array().map(Vec::len), Some(160));
        for c in f["shades"].as_array().unwrap() {
            let got = shades(c["base"].as_str().unwrap(), c["mode"] == "light");
            for (i, g) in got.iter().enumerate() {
                assert_eq!(g.fill, c["shades"][i]["fill"]);
                assert_eq!(g.from, c["shades"][i]["from"]);
                assert_eq!(g.to, c["shades"][i]["to"]);
                assert_eq!(dot_ink(g), c["inks"][i]);
            }
        }
        for c in f["accounts"].as_array().unwrap() {
            let cat: ModelCatalog = serde_json::from_value(c["catalog"].clone()).unwrap();
            let prefs: ProviderOrder = serde_json::from_value(c["prefs"].clone()).unwrap();
            let t = AgentTints::new(Some(&cat), &prefs);
            for check in c["checks"].as_array().unwrap() {
                let provider = check["provider"].as_str().unwrap();
                let tones = t.tones_for(Some((provider, Some(check["id"].as_str().unwrap()))), provider);
                if let Some(p) = check["preset"].as_str() {
                    let preset = PRESETS.iter().find(|x| x.id == p).unwrap();
                    assert_eq!(*tones.unwrap(), Tones::new(preset.mark, preset.light_mark));
                } else {
                    assert!(tones.is_none());
                }
            }
        }
    }

    #[test]
    fn a_shape_s_centre_follows_the_web_build_s_rule() {
        let fixture: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
        let dot = &fixture["dot"];
        assert_eq!((dot["contrast"].as_f64(), dot["dark"].as_str(), dot["light"].as_str()), (Some(DOT_CONTRAST), Some(DOT_DARK), Some(DOT_LIGHT)));
        let mut dark = 0;
        for case in fixture["shades"].as_array().unwrap() {
            let ours: Vec<&str> = shades(case["base"].as_str().unwrap(), case["mode"] == "light").iter().map(dot_ink).collect();
            let theirs: Vec<&str> = case["inks"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
            assert_eq!(ours, theirs, "{} {}", case["base"], case["mode"]);
            dark += ours.iter().filter(|i| **i == DOT_DARK).count();
        }
        assert!(dark > 0, "the fixture has light shades, whose centre is dark");
    }

    #[test]
    fn each_account_wears_the_colour_the_web_build_gives_it() {
        let fixture: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
        for case in fixture["accounts"].as_array().unwrap() {
            let catalog: ModelCatalog = serde_json::from_value(case["catalog"].clone()).unwrap();
            let prefs: ProviderOrder = serde_json::from_value(case["prefs"].clone()).unwrap();
            let tints = AgentTints::new(Some(&catalog), &prefs);
            for want in case["chats"].as_array().unwrap() {
                let provider = want["provider"].as_str().unwrap();
                let chat = want["chat"].as_object().map(|c| (c["provider"].as_str().unwrap(), c.get("providerInstanceId").and_then(|v| v.as_str())));
                let tones = tints.tones_for(chat, provider);
                match want["preset"].as_str() {
                    Some(preset) => {
                        let expected = PRESETS.iter().find(|p| p.id == preset).unwrap();
                        assert_eq!(*tones.expect("tones"), Tones::new(expected.mark, expected.light_mark), "{} → {preset}", want);
                    }
                    // OpenCode's and Mistral Vibe's sub-agents with no colour chosen: their own palette.
                    None => assert!(tones.is_none(), "{want} keeps its own palette"),
                }
            }
        }
    }

    #[test]
    fn an_opencode_account_tints_its_sub_agents_only_in_a_colour_chosen_for_it() {
        // Without a colour, no shades: its creatures keep their own graphite (avatar.rs), switch on
        // or off. With one, that colour's twelve shades, as any account's.
        let catalog: ModelCatalog = serde_json::from_value(serde_json::json!({
            "models": [
                { "provider": "opencode", "model": "opencode/big-pickle", "label": "Big Pickle", "effort": "", "efforts": [], "isDefault": true },
                { "provider": "opencode", "providerInstanceId": "opencode:work", "model": "anthropic/claude-sonnet-5", "label": "Claude Sonnet 5", "effort": "high", "efforts": ["high", "max"], "isDefault": true }
            ],
            "errors": {}, "accounts": [], "accountErrors": {}
        }))
        .unwrap();
        let prefs: ProviderOrder = serde_json::from_value(serde_json::json!({ "order": [], "colors": { "opencode:work": "aqua", "codex:default": "pink" }, "hidden": [], "subagentTint": true })).unwrap();
        let presets = account_presets(&catalog, &prefs);
        assert_eq!((presets.get("opencode:default"), presets.get("opencode:work")), (None, Some(&"aqua")));
        let tints = AgentTints::new(Some(&catalog), &prefs);
        assert!(tints.tones_for(Some(("opencode", None)), "opencode").is_none());
        assert!(tints.tones_for(None, "opencode").is_none());
        let aqua = PRESETS.iter().find(|p| p.id == "aqua").unwrap();
        assert_eq!(*tints.tones_for(Some(("opencode", Some("opencode:work"))), "opencode").unwrap(), Tones::new(aqua.mark, aqua.light_mark));
        // The others as they were: Claude still terracotta beside it.
        let terracotta = PRESETS.iter().find(|p| p.id == "terracotta").unwrap();
        assert_eq!(*tints.tones_for(Some(("claude", None)), "claude").unwrap(), Tones::new(terracotta.mark, terracotta.light_mark));
    }

    #[test]
    fn a_mistral_account_tints_its_cats_only_in_a_colour_chosen_for_it() {
        // The switch on and no colour chosen: no shades, so its cats keep their twelve coats
        // (avatar.rs), black, white, yellow and orange among them, rather than all wearing the
        // shades of one preset (Coral's, before).
        let catalog: ModelCatalog = serde_json::from_value(serde_json::json!({
            "models": [
                { "provider": "mistral", "model": "devstral-2", "label": "Devstral 2", "effort": "medium", "efforts": ["off", "low", "medium", "high", "max"], "isDefault": true }
            ],
            "errors": {}, "accounts": [], "accountErrors": {}
        }))
        .unwrap();
        let mut prefs: ProviderOrder = serde_json::from_value(serde_json::json!({ "order": [], "colors": {}, "hidden": [], "subagentTint": true })).unwrap();
        assert_eq!(account_presets(&catalog, &prefs).get("mistral:default"), None);
        let tints = AgentTints::new(Some(&catalog), &prefs);
        assert!(tints.tones_for(Some(("mistral", None)), "mistral").is_none());
        assert!(tints.tones_for(Some(("mistral", Some("mistral:default"))), "mistral").is_none());
        assert!(tints.tones_for(None, "mistral").is_none());
        // A colour chosen for it: that colour's twelve shades, as any account's, Mistral's own
        // orange included when it is written down.
        for chosen in ["aqua", "coral", "mistral"] {
            prefs.colors.insert("mistral:default".into(), chosen.into());
            assert_eq!(account_presets(&catalog, &prefs).get("mistral:default"), Some(&chosen));
            let tints = AgentTints::new(Some(&catalog), &prefs);
            let p = PRESETS.iter().find(|p| p.id == chosen).unwrap();
            let want = Tones::new(p.mark, p.light_mark);
            assert_eq!(*tints.tones_for(Some(("mistral", None)), "mistral").unwrap(), want, "{chosen}");
            assert_eq!(*tints.tones_for(None, "mistral").unwrap(), want, "{chosen}");
        }
        // A colour outside the palette is none.
        prefs.colors.insert("mistral:default".into(), "outside-palette".into());
        assert!(AgentTints::new(Some(&catalog), &prefs).tones_for(Some(("mistral", None)), "mistral").is_none());
    }

    #[test]
    fn the_presets_are_the_web_build_s_mistral_s_own_among_them() {
        let fixture: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
        let web: Vec<(&str, &str, &str)> = fixture["presets"].as_array().unwrap().iter().map(|p| (p["id"].as_str().unwrap(), p["mark"].as_str().unwrap(), p["light"].as_str().unwrap())).collect();
        let ours: Vec<(&str, &str, &str)> = PRESETS.iter().map(|p| (p.id, p.mark, p.light_mark)).collect();
        assert_eq!(ours, web);
        // Mistral's orange keeps 3:1 on both pages, as every mark.
        let mistral = PRESETS.iter().find(|p| p.id == "mistral").unwrap();
        assert!(contrast(mistral.mark, PAGE_DARK) >= MIN_CONTRAST && contrast(mistral.light_mark, PAGE_LIGHT) >= MIN_CONTRAST);
        // No provider wears it by default but Mistral Vibe, and its sub-agents not even then.
        assert!(AUTO.len() == 10 && !AUTO.contains(&"mistral"));
        assert!(ADAPTERS.iter().all(|p| native_preset(p).is_none_or(|n| n.id != "mistral")));
    }

    #[test]
    fn colours_are_as_far_apart_as_the_web_build_measures_them() {
        let fixture: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
        let pairs = fixture["apart"].as_array().unwrap();
        assert!(pairs.len() >= 40);
        for p in pairs {
            let (a, b, d) = (p["a"].as_str().unwrap(), p["b"].as_str().unwrap(), p["d"].as_f64().unwrap());
            assert!((apart(a, b) - d).abs() < 1e-9, "{a} {b}: {} against {d}", apart(a, b));
        }
        assert_eq!(apart("#ffc800", "#ffc800"), 0.);
        assert!((apart("#000000", "#ffffff") - 1.).abs() < 1e-6, "black to white is OKLab's whole lightness");
    }
}
