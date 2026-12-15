//! When a paired Computer was last seen, in words read at a glance (`.test-data/connect/
//! guscio-centrale.md`, §23.4): «visto oggi alle 9:40», «visto ieri alle 18:40», «visto lunedì»,
//! «visto il 3 novembre», «mai visto». The sidebar says them in a Computer's tooltip, on a folded
//! group's line and in its group's header.
//!
//! The ONE rule lives in packages/contracts/src/computers.ts (`seenWhen`, `seenWords`), which
//! Settings › Computer says; this is its copy, tied to it by the shared vectors in
//! packages/contracts/src/fixtures/seen-words.json (read here, `the_words_are_those_of_the_contracts`,
//! and by packages/contracts/src/seen-words.test.ts). Change both, and the vectors.
//!
//! Days are the person's calendar days: each moment is read with the offset from UTC its zone had
//! at that moment (minutes east), which this Mac's C library says (`offset_at`), as JavaScript's
//! `Date#getTimezoneOffset` does for Settings. The rule itself takes the offsets as numbers, so the
//! vectors fix them and both sides compute the same whatever zone the tests run in.
use std::mem::MaybeUninit;

const DAY: f64 = 86_400_000.;

/// A day since 1970 as (year, month 1–12, day 1–31): the proleptic Gregorian calendar
/// (H. Hinnant's `civil_from_days`), as JavaScript's `Date` reads it.
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// When `at` was, seen from `now` (milliseconds since 1970), each read with its own offset: the
/// words after «visto» (computers.ts `seenWhen`).
pub fn when(at: f64, now: f64, at_offset: i32, now_offset: i32) -> String {
    let here = at + f64::from(at_offset) * 60_000.;
    let there = now + f64::from(now_offset) * 60_000.;
    let (day_here, day_there) = ((here / DAY).floor() as i64, (there / DAY).floor() as i64);
    let minutes = (here.rem_euclid(DAY) / 60_000.).floor() as i64;
    let time = format!("{}:{:02}", minutes / 60, minutes % 60);
    match day_there - day_here {
        0 => cadrega_i18n::tf("shell.dates.todayAt", &[("time", &(time).to_string())]),
        1 => cadrega_i18n::tf("shell.dates.yesterdayAt", &[("time", &(time).to_string())]),
        // 1970-01-01 was a Thursday.
        2..=6 => cadrega_sidebar::weekday_name((day_here + 4).rem_euclid(7) as usize).to_string(),
        _ => {
            let (year, month, day) = civil(day_here);
            // «il 3», «il 1º», and before a vowel's sound «l'8», «l'11».
            let article = match day {
                1 => cadrega_i18n::t("shell.dates.seenFirst").to_string(),
                8 | 11 => cadrega_i18n::tf("shell.dates.seenVowel", &[("day", &day.to_string())]),
                _ => cadrega_i18n::tf("shell.dates.seenDay", &[("day", &day.to_string())]),
            };
            let shown_year = if civil(day_there).0 == year { String::new() } else { format!(" {year}") };
            cadrega_i18n::tf("shell.dates.seenDate", &[("article", &article), ("month", cadrega_sidebar::month_name(month as usize - 1)), ("year", &shown_year)])
        }
    }
}

/// «visto …», or «mai visto» for a Computer never seen (computers.ts `seenWords`).
pub fn words(at: Option<f64>, now: f64, at_offset: i32, now_offset: i32) -> String {
    match at.filter(|at| at.is_finite()) {
        Some(at) => cadrega_i18n::tf("shell.sidebar.seen", &[("value", &(when(at, now, at_offset, now_offset)).to_string())]),
        None => cadrega_i18n::t("shell.dates.neverSeen").to_string(),
    }
}

/// The offset from UTC this Mac's zone had at `at` (ms since 1970), in minutes east: the C
/// library's `localtime_r`, from the zone the process has.
pub fn offset_at(at: f64) -> i32 {
    let seconds = (at / 1000.).floor() as libc::time_t;
    unsafe {
        let mut tm = MaybeUninit::<libc::tm>::zeroed();
        if libc::localtime_r(&seconds, tm.as_mut_ptr()).is_null() {
            return 0;
        }
        (tm.assume_init().tm_gmtoff / 60) as i32
    }
}

/// When `at` was, from `now`, in this Mac's zone (`words` with its offsets then and now).
pub fn last_seen(at: Option<f64>, now: f64) -> String {
    words(at, now, at.map_or(0, offset_at), offset_at(now))
}

/// The words after «visto», in this Mac's zone: what a not-live Computer's folded line says its
/// rows are as of.
pub fn last_when(at: f64, now: f64) -> String {
    when(at, now, offset_at(at), offset_at(now))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Vector {
        why: String,
        at: Option<f64>,
        now: f64,
        at_offset: i32,
        now_offset: i32,
        when: Option<String>,
        words: String,
    }

    #[test]
    fn the_words_are_those_of_the_contracts() {
        let doc: serde_json::Value = serde_json::from_str(include_str!("../../../packages/contracts/src/fixtures/seen-words.json")).unwrap();
        let vectors: Vec<Vector> = serde_json::from_value(doc["vectors"].clone()).unwrap();
        assert!(vectors.len() >= 15);
        for v in &vectors {
            assert_eq!(words(v.at, v.now, v.at_offset, v.now_offset), v.words, "{}", v.why);
            if let (Some(at), Some(expected)) = (v.at, v.when.as_deref()) {
                assert_eq!(when(at, v.now, v.at_offset, v.now_offset), expected, "{}", v.why);
            }
        }
    }

    #[test]
    fn the_calendar_is_javascripts() {
        assert_eq!(civil(0), (1970, 1, 1));
        assert_eq!(civil(-1), (1969, 12, 31));
        // 2024 was a leap year; 2100 will not be.
        assert_eq!(civil(19_782), (2024, 2, 29));
        assert_eq!(civil(47_540), (2100, 2, 28));
        assert_eq!(civil(47_541), (2100, 3, 1));
    }

    #[test]
    fn in_this_macs_zone_a_moment_is_seen_today() {
        let now = 1_795_078_800_000.;
        assert!(last_seen(Some(now), now).starts_with("visto oggi alle "));
        assert_eq!(last_seen(None, now), "mai visto");
        assert!(last_when(now, now).starts_with("oggi alle "));
    }
}
