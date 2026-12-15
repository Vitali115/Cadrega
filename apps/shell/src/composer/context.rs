//! The context ring and its card (ContextUsage.tsx): how full the window is, its level, the
//! token counts as the card writes them, and the breakdown by category in the contracts'
//! order and colours.
use super::models::ContextUsage;

/// contracts `contextCategories`: key, label, colour.
fn categories() -> [(&'static str, &'static str, &'static str); 7] {
    [
        ("systemPrompt", cadrega_i18n::t("shell.composer.systemPrompt"), "#999999"),
        ("toolDefinitions", cadrega_i18n::t("shell.composer.toolDefinitions"), "#9583ed"),
        ("rules", cadrega_i18n::t("shell.composer.rules"), "#39a269"),
        ("skills", cadrega_i18n::t("shell.composer.skills"), "#f2b763"),
        ("mcp", cadrega_i18n::t("shell.composer.mcpDynamicTools"), "#ad8ba6"),
        ("subagents", cadrega_i18n::t("shell.composer.subagentDefinitions"), "#78ace4"),
        ("conversation", cadrega_i18n::t("shell.composer.conversation"), "#d77b74"),
    ]
}
/// What the provider did not attribute, and the bar of a report without categories.
pub const UNATTRIBUTED: &str = "#999";

/// `data-level` of the ring: past 70 % it says its percentage, at 100 % it is full.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    Normal,
    High,
    Full,
}

/// What the ring and its card show.
#[derive(Clone, Debug, PartialEq)]
pub struct ContextView {
    /// Rounded; None when not reported.
    pub percent: Option<f64>,
    /// The ring's arc, 0–100.
    pub ratio: f64,
    pub level: Level,
    /// «70%» beside the ring, shown past 70 %.
    pub shows_percent: bool,
    pub label: String,
    pub full: String,
    pub tokens: String,
    /// The bar's segments: width as a share of the capacity (0–1) and colour.
    pub segments: Vec<(f64, &'static str)>,
    /// The legend: label, colour, tokens.
    pub legend: Vec<(&'static str, &'static str, String)>,
    pub inconsistent: bool,
}

/// ContextUsage.tsx `tokens`.
pub fn tokens(value: Option<f64>, capacity: bool) -> String {
    let Some(v) = value else { return "—".into() };
    if v < 1000. {
        return format!("{}", super::fit::js_round(v as f32) as i64);
    }
    let unit = if v >= 1e6 { 1e6 } else { 1000. };
    let formatted = format!("{:.1}", v / unit);
    let shown = if capacity { formatted.trim_end_matches('0').trim_end_matches('.').to_string() } else { formatted };
    format!("{shown}{}", if unit == 1e6 { "M" } else { "K" })
}

impl ContextView {
    pub fn of(usage: Option<&ContextUsage>) -> ContextView {
        let percent = usage.and_then(ContextUsage::percent);
        let ratio = match usage {
            Some(ContextUsage { used: Some(u), capacity: Some(c), .. }) if *c > 0. => (u / c * 100.).min(100.),
            _ => 0.,
        };
        let level = match percent {
            Some(p) if p >= 100. => Level::Full,
            Some(p) if p > 70. => Level::High,
            _ => Level::Normal,
        };
        let known: f64 = usage.map_or(0., |u| u.categories.values().sum());
        let consistent = usage.and_then(|u| u.used).is_some_and(|used| known <= used);
        let capacity = usage.and_then(|u| u.capacity).filter(|c| *c > 0.);
        let segmented = capacity.is_some() && known > 0. && consistent;
        let mut segments = Vec::new();
        if let (true, Some(cap), Some(u)) = (segmented, capacity, usage) {
            for (key, _, colour) in categories() {
                segments.push((u.categories.get(key).copied().unwrap_or(0.) / cap, colour));
            }
            let used = u.used.unwrap_or(0.);
            if used > known {
                segments.push(((used - known) / cap, UNATTRIBUTED));
            }
        } else {
            segments.push((ratio / 100., UNATTRIBUTED));
        }
        let usage_label = percent.map_or_else(
            || cadrega_i18n::t("shell.composer.notReported").to_owned(),
            |p| cadrega_i18n::tf("shell.composer.percentFull", &[("p", &p.to_string())]),
        );
        ContextView {
            percent,
            ratio,
            level,
            shows_percent: percent.is_some_and(|p| p > 70.),
            label: cadrega_i18n::tf("shell.composer.contextUsage", &[("value", &usage_label)]),
            full: percent.map_or_else(
                || cadrega_i18n::t("shell.composer.unknownUsage").to_owned(),
                |p| cadrega_i18n::tf("shell.composer.percentTitle", &[("p", &p.to_string())]),
            ),
            tokens: usage.map_or_else(
                || cadrega_i18n::t("shell.composer.tokensNotReported").to_owned(),
                |u| cadrega_i18n::tf("shell.composer.tokens", &[("value", &tokens(u.used, false)), ("second", &tokens(u.capacity, true))]),
            ),
            segments,
            legend: categories().iter().map(|(key, label, colour)| (*label, *colour, tokens(usage.and_then(|u| u.categories.get(*key).copied()), false))).collect(),
            inconsistent: usage.is_some_and(|u| u.used.is_some()) && !consistent,
        }
    }
}
