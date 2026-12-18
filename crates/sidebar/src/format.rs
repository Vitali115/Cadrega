//! The words and short forms the sidebar writes.
use cadrega_core_client::Provider;

const MINUTE: u64 = 60;
const HOUR: u64 = 3600;
const DAY: u64 = 86_400;

/// Whole seconds from `at` to `now` (milliseconds), never below zero: a date a little ahead of
/// this clock reads as now.
pub(crate) fn seconds_since(at: f64, now: f64) -> u64 {
    ((now - at) / 1000.).floor().max(0.) as u64
}

/// A span in the app's short units: "12s", "5m", "3h", "2d", "1w", "4mo", "1y"; and the whole
/// second, counted from the span's start, at which the text becomes another (the unit's next
/// step, or the next unit). `shortAge` in sidebarView.ts.
pub fn age(s: u64) -> (String, u64) {
    if s < MINUTE {
        return (format!("{}{}", s, cadrega_i18n::t("shell.dates.secondUnit")), s + 1);
    }
    let m = s / MINUTE;
    if m < 60 {
        return (format!("{}{}", m, cadrega_i18n::t("shell.dates.minuteUnit")), (m + 1) * MINUTE);
    }
    let h = m / 60;
    if h < 24 {
        return (format!("{}{}", h, cadrega_i18n::t("shell.dates.hourUnit")), (h + 1) * HOUR);
    }
    let d = h / 24;
    match d {
        0..7 => (format!("{}{}", d, cadrega_i18n::t("shell.dates.dayUnit")), (d + 1) * DAY),
        7..30 => (format!("{}{}", d / 7, cadrega_i18n::t("shell.dates.weekUnit")), ((d / 7 + 1) * 7).min(30) * DAY),
        30..365 => (format!("{}{}", d / 30, cadrega_i18n::t("shell.dates.monthUnit")), ((d / 30 + 1) * 30).min(365) * DAY),
        _ => (format!("{}{}", d / 365, cadrega_i18n::t("shell.dates.yearUnit")), (d / 365 + 1) * 365 * DAY),
    }
}

/// How long ago, in the fewest characters: "now", "5m", "3h", "2d", "1w", "4mo", "1y"
/// (`relativeTime` in sidebarView.ts): a fork's age in Projects, which changes at most once a minute.
pub fn relative_time(at: f64, now: f64) -> String {
    let s = seconds_since(at, now);
    if s < MINUTE { cadrega_i18n::t("shell.dates.now").into() } else { age(s).0 }
}

/// A folder's last name ("/work/app/" is "app"); the path itself when it has none.
pub fn basename(path: &str) -> &str {
    path.split(['/', '\\']).rfind(|part| !part.is_empty()).unwrap_or(path)
}

/// A path with the home folder as "~" (`homePath` in Sidebar.tsx).
pub fn home_path(cwd: &str) -> String {
    for root in ["/Users/", "/home/"] {
        let Some(rest) = cwd.strip_prefix(root) else { continue };
        let user = rest.find('/').unwrap_or(rest.len());
        if user > 0 {
            return format!("~{}", &rest[user..]);
        }
    }
    cwd.to_string()
}

/// A provider's name, as the sidebar's metadata and a Bot's second line say it.
pub fn provider_label(provider: Provider) -> &'static str {
    match provider {
        Provider::Codex => "Codex",
        Provider::Claude => "Claude",
        Provider::Grok => "Grok",
        Provider::Meta => "Muse Code",
        Provider::Antigravity => "Antigravity",
        Provider::Opencode => "OpenCode",
        Provider::Mistral => "Mistral Vibe",
        Provider::Demo => "Diagnostic stream",
        Provider::Unknown => "",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ages_in_the_fewest_characters() {
        let at = 1_000_000_000_000.;
        let ago = |s: f64| relative_time(at - s * 1000., at);
        assert_eq!(ago(-5.), "now");
        assert_eq!(ago(59.), "now");
        assert_eq!(ago(60.), "1m");
        assert_eq!(ago(3599.), "59m");
        assert_eq!(ago(3600.), "1h");
        assert_eq!(ago(86_400.), "1d");
        assert_eq!(ago(6. * 86_400.), "6d");
        assert_eq!(ago(7. * 86_400.), "1w");
        assert_eq!(ago(29. * 86_400.), "4w");
        assert_eq!(ago(30. * 86_400.), "1mo");
        assert_eq!(ago(364. * 86_400.), "12mo");
        assert_eq!(ago(365. * 86_400.), "1y");
    }

    #[test]
    fn an_age_says_when_it_becomes_another() {
        let day = 86_400;
        let cases: [(u64, &str, u64); 16] = [
            (0, "0s", 1),
            (59, "59s", 60),
            (60, "1m", 120),
            (3599, "59m", 3600),
            (3600, "1h", 7200),
            (day - 1, "23h", day),
            (day, "1d", 2 * day),
            (6 * day, "6d", 7 * day),
            (7 * day, "1w", 14 * day),
            (28 * day, "4w", 30 * day),
            (29 * day + 1, "4w", 30 * day),
            (30 * day, "1mo", 60 * day),
            (359 * day, "11mo", 360 * day),
            (360 * day, "12mo", 365 * day),
            (365 * day, "1y", 730 * day),
            (800 * day, "2y", 1095 * day),
        ];
        for (s, text, next) in cases {
            assert_eq!(age(s), (text.to_string(), next), "{s}");
            // The text holds until `next` and changes there.
            assert_eq!(age(next - 1).0, text, "{s} just before");
            assert_ne!(age(next).0, text, "{s} at");
        }
    }

    #[test]
    fn names_and_paths() {
        assert_eq!(basename("/work/app/"), "app");
        assert_eq!(basename("C:\\work\\api"), "api");
        assert_eq!(basename("/"), "/");
        assert_eq!(basename(""), "");
        assert_eq!(home_path("/Users/ada/work"), "~/work");
        assert_eq!(home_path("/Users/ada"), "~");
        assert_eq!(home_path("/home/ada/x"), "~/x");
        assert_eq!(home_path("/Users/"), "/Users/");
        assert_eq!(home_path("/srv/work"), "/srv/work");
    }
}
