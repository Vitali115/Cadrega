//! A zone written as a POSIX `TZ` rule (`CET-1CEST,M3.5.0,M10.5.0/3`), for Windows: its C
//! library reads `TZ` only as a name and an offset, with the United States' summer time, and
//! knows no zone names. The rule is what tzfile(5) keeps at the end of every zone for the years
//! after its last change, and what glibc and macOS read in `TZ`: offsets west of Greenwich, a
//! summer time one hour ahead unless it says otherwise, changes at 02:00 local unless it says
//! otherwise, hours from -167 to 167 (RFC 8536). With no summer rule, the zone is left to the C
//! library, as anything else this does not read: a zone name, `:name`, `CET-1CEST`.
use super::{Local, day_number};

const DAY: i64 = 86_400;

/// A zone's standard and summer offsets, east of Greenwich in seconds, and when summer time
/// begins and ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Zone {
    standard: i64,
    summer: Option<Summer>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Summer {
    offset: i64,
    /// On the standard clock.
    begins: Change,
    /// On the summer clock.
    ends: Change,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Change {
    day: Day,
    /// Seconds after the local midnight that day begins at.
    at: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Day {
    /// `Jn`: 1–365, the 29th of February never counted.
    Julian(u16),
    /// `n`: 0–365, the 29th of February counted.
    OfYear(u16),
    /// `Mm.w.d`: month 1–12, week 1–5 (5 the last), weekday 0 Sunday … 6 Saturday.
    Month { month: u32, week: u32, weekday: u32 },
}

impl Zone {
    /// The zone `TZ` names, when it is a rule this reads.
    #[cfg(windows)]
    pub(super) fn from_env() -> Option<Zone> {
        Zone::parse(&std::env::var("TZ").ok()?)
    }

    pub(super) fn parse(rule: &str) -> Option<Zone> {
        let mut p = Parser { rest: rule.as_bytes() };
        p.name()?;
        let standard = -p.offset(24)?;
        if p.rest.is_empty() {
            return Some(Zone { standard, summer: None });
        }
        p.name()?;
        let offset = if p.rest.first().is_some_and(|c| *c != b',') { -p.offset(24)? } else { standard + 3_600 };
        // The C library's own reading, United States rules, when no rule is written.
        if p.rest.is_empty() {
            return None;
        }
        let begins = p.change()?;
        let ends = p.change()?;
        p.rest.is_empty().then_some(Zone { standard, summer: Some(Summer { offset, begins, ends }) })
    }

    /// `localtime_r`: the local day and time of a second since the epoch.
    pub(super) fn localtime(&self, seconds: i64) -> Local {
        let local = seconds + self.offset_at(seconds);
        let days = local.div_euclid(DAY);
        let of_day = local.rem_euclid(DAY);
        let (year, month, day) = civil(days);
        Local { year, month, day, hours: (of_day / 3_600) as u32, minutes: (of_day % 3_600 / 60) as u32, weekday: weekday(days) }
    }

    /// `mktime`: the second a local day and time stand for, carrying over days and months out of
    /// range as `mktime` does. Summer time as `isdst` says; -1 is the zone's to say, as `Date`
    /// says it: the earlier of two when the clock goes back, the offset before the change for an
    /// hour the clock skips.
    pub(super) fn mktime(&self, year: i32, month: i32, day: i32, hours: i32, minutes: i32, isdst: i32) -> i64 {
        let months = i64::from(year) * 12 + i64::from(month) - 1;
        let (year, month) = (months.div_euclid(12) as i32, (months.rem_euclid(12) + 1) as u32);
        let local = (day_number(year, month, 1) + i64::from(day) - 1) * DAY + i64::from(hours) * 3_600 + i64::from(minutes) * 60;
        let Some(summer) = self.summer else { return local - self.standard };
        match isdst {
            0 => local - self.standard,
            1.. => local - summer.offset,
            _ => {
                let (standard, summer) = (local - self.standard, local - summer.offset);
                let fits = |t: i64| t + self.offset_at(t) == local;
                match (fits(standard), fits(summer)) {
                    (true, true) => standard.min(summer),
                    (true, false) => standard,
                    (false, true) => summer,
                    (false, false) => standard.max(summer),
                }
            }
        }
    }

    /// The offset east of Greenwich in force at a second since the epoch.
    fn offset_at(&self, seconds: i64) -> i64 {
        let Some(summer) = self.summer else { return self.standard };
        let (year, _, _) = civil((seconds + self.standard).div_euclid(DAY));
        let begins = summer.begins.local(year) - self.standard;
        let ends = summer.ends.local(year) - summer.offset;
        let inside = if begins < ends { begins <= seconds && seconds < ends } else { !(ends <= seconds && seconds < begins) };
        if inside { summer.offset } else { self.standard }
    }
}

impl Change {
    /// The local second, counted from the epoch, this change happens at in a year.
    fn local(self, year: i32) -> i64 {
        let first = day_number(year, 1, 1);
        let day = match self.day {
            Day::Julian(n) => first + i64::from(n) - 1 + i64::from(leap(year) && n >= 60),
            Day::OfYear(n) => first + i64::from(n),
            Day::Month { month, week, weekday: wanted } => {
                let start = day_number(year, month, 1);
                let length = if month == 12 { day_number(year + 1, 1, 1) } else { day_number(year, month + 1, 1) } - start;
                let mut day = (i64::from(wanted) - i64::from(weekday(start))).rem_euclid(7) + 7 * (i64::from(week) - 1);
                while day >= length {
                    day -= 7;
                }
                start + day
            }
        };
        day * DAY + self.at
    }
}

struct Parser<'a> {
    rest: &'a [u8],
}

impl Parser<'_> {
    /// A zone's abbreviation: three letters or more, or anything but `>` between `<` and `>`.
    fn name(&mut self) -> Option<()> {
        let length = if self.rest.first() == Some(&b'<') {
            let close = self.rest.iter().position(|c| *c == b'>')?;
            (close >= 4).then_some(())?;
            close + 1
        } else {
            let letters = self.rest.iter().take_while(|c| c.is_ascii_alphabetic()).count();
            (letters >= 3).then_some(())?;
            letters
        };
        self.rest = &self.rest[length..];
        Some(())
    }

    /// `[+|-]hh[:mm[:ss]]`, in seconds, hours up to `most`.
    fn offset(&mut self, most: i64) -> Option<i64> {
        let sign = match self.rest.first() {
            Some(b'-') => -1,
            Some(b'+') => 1,
            _ => 0,
        };
        if sign != 0 {
            self.rest = &self.rest[1..];
        }
        let hours = self.number(3)?;
        (hours <= most).then_some(())?;
        let mut seconds = hours * 3_600;
        for scale in [60, 1] {
            if self.rest.first() != Some(&b':') {
                break;
            }
            self.rest = &self.rest[1..];
            let n = self.number(2)?;
            (n < 60).then_some(())?;
            seconds += n * scale;
        }
        Some(if sign < 0 { -seconds } else { seconds })
    }

    /// `,date[/time]`.
    fn change(&mut self) -> Option<Change> {
        self.eat(b',')?;
        let day = match self.rest.first()? {
            b'J' => {
                self.rest = &self.rest[1..];
                let n = self.number(3)?;
                (1..=365).contains(&n).then_some(Day::Julian(n as u16))?
            }
            b'M' => {
                self.rest = &self.rest[1..];
                let month = self.number(2)?;
                self.eat(b'.')?;
                let week = self.number(1)?;
                self.eat(b'.')?;
                let weekday = self.number(1)?;
                ((1..=12).contains(&month) && (1..=5).contains(&week) && weekday <= 6).then_some(Day::Month { month: month as u32, week: week as u32, weekday: weekday as u32 })?
            }
            _ => {
                let n = self.number(3)?;
                (n <= 365).then_some(Day::OfYear(n as u16))?
            }
        };
        let at = if self.eat(b'/').is_some() { self.offset(167)? } else { 7_200 };
        Some(Change { day, at })
    }

    /// Up to `digits` digits, one at least.
    fn number(&mut self, digits: usize) -> Option<i64> {
        let length = self.rest.iter().take(digits).take_while(|c| c.is_ascii_digit()).count();
        (length > 0).then_some(())?;
        let n = self.rest[..length].iter().fold(0, |n, c| n * 10 + i64::from(c - b'0'));
        self.rest = &self.rest[length..];
        Some(n)
    }

    fn eat(&mut self, c: u8) -> Option<()> {
        (self.rest.first() == Some(&c)).then(|| self.rest = &self.rest[1..])
    }
}

fn leap(year: i32) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

/// 0 Sunday … 6 Saturday, of a day since 1 January 1970 (a Thursday).
fn weekday(days: i64) -> u32 {
    (days + 4).rem_euclid(7) as u32
}

/// The calendar day of a day since 1 January 1970: `(year, month 1–12, day)`, `day_number`'s
/// inverse.
fn civil(days: i64) -> (i32, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let of_era = z.rem_euclid(146_097);
    let year_of_era = (of_era - of_era / 1_460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let m = (5 * of_year + 2) / 153;
    let day = (of_year - (153 * m + 2) / 5 + 1) as u32;
    let month = if m < 10 { m + 3 } else { m - 9 } as u32;
    let year = (year_of_era + era * 400 + i64::from(month <= 2)) as i32;
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROME: &str = "CET-1CEST,M3.5.0,M10.5.0/3";
    /// St. John's from 2007 to 2010, when its clocks changed at 00:01.
    const ST_JOHNS_2009: &str = "NST3:30NDT,M3.2.0/0:01,M11.1.0/0:01";

    fn at(zone: &str, seconds: i64) -> (i32, u32, u32, u32, u32, u32) {
        let p = Zone::parse(zone).unwrap().localtime(seconds);
        (p.year, p.month, p.day, p.hours, p.minutes, p.weekday)
    }

    #[test]
    fn reads_the_rules_and_leaves_the_rest_to_the_c_library() {
        assert_eq!(Zone::parse(ROME).map(|z| (z.standard, z.summer.unwrap().offset)), Some((3_600, 7_200)));
        assert_eq!(Zone::parse(ST_JOHNS_2009).map(|z| (z.standard, z.summer.unwrap().offset)), Some((-12_600, -9_000)));
        assert_eq!(Zone::parse("UTC0"), Some(Zone { standard: 0, summer: None }));
        assert_eq!(Zone::parse("<+0545>-5:45").map(|z| z.standard), Some(20_700));
        assert_eq!(Zone::parse("<-03>3<-02>,M3.5.0/-2,M10.5.0/-1").map(|z| z.summer.unwrap().begins.at), Some(-7_200));
        assert_eq!(Zone::parse("EST5EDT4,J60/2:30,300/2").map(|z| z.summer.unwrap().offset), Some(-14_400));
        for other in ["", "Europe/Rome", ":Europe/Rome", "CET-1CEST", "CET", "CE-1", "CET-1CEST,M3.5.0", "CET-1CEST,M13.5.0,M10.5.0", "CET-1CEST,M3.5.0,M10.5.0/3x", "CET-25"] {
            assert_eq!(Zone::parse(other), None, "{other}");
        }
    }

    #[test]
    fn local_days_and_times_are_the_zones() {
        // zdump -v Europe/Rome: 2025-03-30 00:59:59 UT is 01:59:59 CET, a second later 03:00 CEST.
        assert_eq!(at(ROME, 1_743_296_399), (2025, 3, 30, 1, 59, 0));
        assert_eq!(at(ROME, 1_743_296_400), (2025, 3, 30, 3, 0, 0));
        // 2025-10-26 00:59:59 UT is 02:59:59 CEST, a second later 02:00 CET.
        assert_eq!(at(ROME, 1_761_440_399), (2025, 10, 26, 2, 59, 0));
        assert_eq!(at(ROME, 1_761_440_400), (2025, 10, 26, 2, 0, 0));
        assert_eq!(at(ROME, 1_767_225_600), (2026, 1, 1, 1, 0, 4));
        // zdump -v America/St_Johns: 2009-03-08 03:30:59 UT is 00:00:59 NST, then 01:01 NDT;
        // 2009-11-01 02:30:59 UT is 00:00:59 NDT, then 23:01 NST of the day before.
        assert_eq!(at(ST_JOHNS_2009, 1_236_483_059), (2009, 3, 8, 0, 0, 0));
        assert_eq!(at(ST_JOHNS_2009, 1_236_483_060), (2009, 3, 8, 1, 1, 0));
        assert_eq!(at(ST_JOHNS_2009, 1_257_042_659), (2009, 11, 1, 0, 0, 0));
        assert_eq!(at(ST_JOHNS_2009, 1_257_042_660), (2009, 10, 31, 23, 1, 6));
        // South of the equator summer straddles the new year: Sydney in January is AEDT.
        assert_eq!(at("AEST-10AEDT,M10.1.0,M4.1.0/3", 1_767_225_600), (2026, 1, 1, 11, 0, 4));
        assert_eq!(at("AEST-10AEDT,M10.1.0,M4.1.0/3", 1_782_864_000), (2026, 7, 1, 10, 0, 3));
    }

    #[test]
    fn local_times_come_back_as_date_takes_them() {
        let rome = Zone::parse(ROME).unwrap();
        assert_eq!(rome.mktime(2026, 1, 15, 12, 0, -1), 1_768_474_800);
        // Days and months out of range carry over: the 0th of March is the last of February.
        assert_eq!(rome.mktime(2026, 3, 0, 12, 0, -1), rome.mktime(2026, 2, 28, 12, 0, -1));
        assert_eq!(rome.mktime(2026, 13, 1, 0, 0, -1), rome.mktime(2027, 1, 1, 0, 0, -1));
        assert_eq!(rome.mktime(2026, 1, -30, 0, 0, -1), rome.mktime(2025, 12, 1, 0, 0, -1));
        // 02:30 on 29 March 2026 is skipped: the offset before the change, so 03:30 CEST.
        assert_eq!(rome.mktime(2026, 3, 29, 2, 30, -1), 1_774_747_800);
        assert_eq!(rome.localtime(1_774_747_800).hours, 3);
        // 02:30 on 25 October 2026 comes twice: the earlier, in CEST.
        assert_eq!(rome.mktime(2026, 10, 25, 2, 30, -1), 1_792_888_200);
        assert_eq!(rome.mktime(2026, 10, 25, 2, 30, 1), 1_792_888_200);
        assert_eq!(rome.mktime(2026, 10, 25, 2, 30, 0), 1_792_891_800);
        // Midnight of 1 November 2009 in St. John's came twice: the earlier, in NDT.
        let st_johns = Zone::parse(ST_JOHNS_2009).unwrap();
        assert_eq!(st_johns.mktime(2009, 11, 1, 0, 0, -1), 1_257_042_600);
    }

    #[test]
    fn civil_days_are_day_numbers_inverse() {
        for days in (-800_000..800_000).step_by(997) {
            let (year, month, day) = civil(days);
            assert_eq!(day_number(year, month, day), days);
        }
        assert_eq!(civil(0), (1970, 1, 1));
        assert_eq!(civil(day_number(2028, 2, 29)), (2028, 2, 29));
    }
}
