//! The person's calendar, for the sidebar's date groups. Days begin at local midnight, so a
//! day across a change to or from summer time is 23 or 25 hours long, as JavaScript's `Date`
//! has it; the C library's `localtime_r` and `mktime` keep the same rules, from the same zone.
//! On Windows, whose C library reads in `TZ` neither zone names nor summer rules, a `TZ` written
//! as a POSIX rule is read here (`zone`), and the C library keeps the zone otherwise.
#[cfg(any(windows, test))]
mod zone;

/// Local calendar names. Sunday and January have index zero.
pub fn weekday_short(index: usize) -> &'static str {
    match index {
        0 => cadrega_i18n::t("shell.calendar.weekday_short.sun"),
        1 => cadrega_i18n::t("shell.calendar.weekday_short.mon"),
        2 => cadrega_i18n::t("shell.calendar.weekday_short.tue"),
        3 => cadrega_i18n::t("shell.calendar.weekday_short.wed"),
        4 => cadrega_i18n::t("shell.calendar.weekday_short.thu"),
        5 => cadrega_i18n::t("shell.calendar.weekday_short.fri"),
        6 => cadrega_i18n::t("shell.calendar.weekday_short.sat"),
        _ => "",
    }
}

pub fn month_short(index: usize) -> &'static str {
    match index {
        0 => cadrega_i18n::t("shell.calendar.month_short.jan"),
        1 => cadrega_i18n::t("shell.calendar.month_short.feb"),
        2 => cadrega_i18n::t("shell.calendar.month_short.mar"),
        3 => cadrega_i18n::t("shell.calendar.month_short.apr"),
        4 => cadrega_i18n::t("shell.calendar.month_short.may"),
        5 => cadrega_i18n::t("shell.calendar.month_short.jun"),
        6 => cadrega_i18n::t("shell.calendar.month_short.jul"),
        7 => cadrega_i18n::t("shell.calendar.month_short.aug"),
        8 => cadrega_i18n::t("shell.calendar.month_short.sep"),
        9 => cadrega_i18n::t("shell.calendar.month_short.oct"),
        10 => cadrega_i18n::t("shell.calendar.month_short.nov"),
        11 => cadrega_i18n::t("shell.calendar.month_short.dec"),
        _ => "",
    }
}

pub fn weekday_name(index: usize) -> &'static str {
    match index {
        0 => cadrega_i18n::t("shell.calendar.weekday_name.sunday"),
        1 => cadrega_i18n::t("shell.calendar.weekday_name.monday"),
        2 => cadrega_i18n::t("shell.calendar.weekday_name.tuesday"),
        3 => cadrega_i18n::t("shell.calendar.weekday_name.wednesday"),
        4 => cadrega_i18n::t("shell.calendar.weekday_name.thursday"),
        5 => cadrega_i18n::t("shell.calendar.weekday_name.friday"),
        6 => cadrega_i18n::t("shell.calendar.weekday_name.saturday"),
        _ => "",
    }
}

pub fn month_name(index: usize) -> &'static str {
    match index {
        0 => cadrega_i18n::t("shell.calendar.month_name.january"),
        1 => cadrega_i18n::t("shell.calendar.month_name.february"),
        2 => cadrega_i18n::t("shell.calendar.month_name.march"),
        3 => cadrega_i18n::t("shell.calendar.month_name.april"),
        4 => cadrega_i18n::t("shell.calendar.month_name.may"),
        5 => cadrega_i18n::t("shell.calendar.month_name.june"),
        6 => cadrega_i18n::t("shell.calendar.month_name.july"),
        7 => cadrega_i18n::t("shell.calendar.month_name.august"),
        8 => cadrega_i18n::t("shell.calendar.month_name.september"),
        9 => cadrega_i18n::t("shell.calendar.month_name.october"),
        10 => cadrega_i18n::t("shell.calendar.month_name.november"),
        11 => cadrega_i18n::t("shell.calendar.month_name.december"),
        _ => "",
    }
}

pub fn weekday_title(index: usize) -> &'static str {
    match index {
        0 => cadrega_i18n::t("shell.calendar.weekday_title.sunday"),
        1 => cadrega_i18n::t("shell.calendar.weekday_title.monday"),
        2 => cadrega_i18n::t("shell.calendar.weekday_title.tuesday"),
        3 => cadrega_i18n::t("shell.calendar.weekday_title.wednesday"),
        4 => cadrega_i18n::t("shell.calendar.weekday_title.thursday"),
        5 => cadrega_i18n::t("shell.calendar.weekday_title.friday"),
        6 => cadrega_i18n::t("shell.calendar.weekday_title.saturday"),
        _ => "",
    }
}

/// The sidebar's date groups (`sidebarDate` in sidebarView.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DateBucket {
    Today,
    Yesterday,
    /// Within the last 7 days.
    Week,
    /// Within the last 30 days.
    Month,
    Older,
}

impl DateBucket {
    pub const ALL: [DateBucket; 5] = [DateBucket::Today, DateBucket::Yesterday, DateBucket::Week, DateBucket::Month, DateBucket::Older];

    /// As the TypeScript names it, in the group's id (`date:today`).
    pub fn id(self) -> &'static str {
        match self {
            DateBucket::Today => "today",
            DateBucket::Yesterday => "yesterday",
            DateBucket::Week => "week",
            DateBucket::Month => "month",
            DateBucket::Older => "older",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            DateBucket::Today => cadrega_i18n::t("shell.sidebar.today"),
            DateBucket::Yesterday => cadrega_i18n::t("shell.sidebar.yesterday"),
            DateBucket::Week => cadrega_i18n::t("shell.sidebar.last7Days"),
            DateBucket::Month => cadrega_i18n::t("shell.sidebar.last30Days"),
            DateBucket::Older => cadrega_i18n::t("shell.sidebar.older"),
        }
    }
}

/// The local midnight `days` days before the day `now` falls in, in milliseconds since the
/// epoch: `Date#setHours(0, 0, 0, 0)`, then `setDate(getDate() - days)`.
pub fn local_midnight(now: f64, days: i32) -> f64 {
    let Some(p) = sys::localtime((now / 1000.).floor() as i64) else { return now };
    // Whether summer time applies on that day is the zone's to say.
    sys::mktime(p.year, p.month as i32, p.day as i32 - days, 0, 0, -1) as f64 * 1000.
}

/// Where the date groups begin, seen from a `now`: the local midnights 0, 1, 7 and 30 days
/// back. Read once for a whole list: each is a `localtime_r` and a `mktime`, and the list is
/// made again every frame.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Days([f64; 4]);

impl Days {
    pub(crate) fn seen_from(now: f64) -> Days {
        Days([0, 1, 7, 30].map(|days| local_midnight(now, days)))
    }

    /// Which date group a time (ms) goes in.
    pub(crate) fn bucket(&self, at: f64) -> DateBucket {
        let [today, yesterday, week, month] = self.0;
        if at >= today {
            DateBucket::Today
        } else if at >= yesterday {
            DateBucket::Yesterday
        } else if at >= week {
            DateBucket::Week
        } else if at >= month {
            DateBucket::Month
        } else {
            DateBucket::Older
        }
    }
}

/// Which date group a time (ms) goes in, seen from `now`.
pub fn sidebar_date(at: f64, now: f64) -> DateBucket {
    Days::seen_from(now).bucket(at)
}

/// A local day and time, as the person's calendar has it (`LocalParts` in sidebarView.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Local {
    pub(crate) year: i32,
    /// 1–12.
    pub(crate) month: u32,
    pub(crate) day: u32,
    pub(crate) hours: u32,
    pub(crate) minutes: u32,
    /// 0 Sunday … 6 Saturday.
    pub(crate) weekday: u32,
}

/// The local day and time of a moment (ms), as `Date`'s getters read it.
pub(crate) fn local_parts(at: f64) -> Local {
    sys::localtime((at / 1000.).floor() as i64).unwrap_or(Local { year: 1970, month: 1, day: 1, hours: 0, minutes: 0, weekday: 4 })
}

/// `mktime` of a local day and time, summer time as `isdst` says (-1: the zone's to say), in ms.
fn make_time(year: i32, month: u32, day: i32, hours: u32, minutes: u32, isdst: i32) -> f64 {
    sys::mktime(year, month as i32, day, hours as i32, minutes as i32, isdst) as f64 * 1000.
}

/// The C library's `localtime_r` and `mktime`, by seconds since the epoch: the zone it keeps
/// (`TZ`, or the system's), with its history of changes.
#[cfg(unix)]
mod sys {
    use super::Local;
    use std::mem::MaybeUninit;

    pub(super) fn localtime(seconds: i64) -> Option<Local> {
        let seconds = seconds as libc::time_t;
        // SAFETY: localtime_r writes the broken-down time into `tm`, which outlives the call.
        unsafe {
            let mut tm = MaybeUninit::<libc::tm>::zeroed();
            if libc::localtime_r(&seconds, tm.as_mut_ptr()).is_null() {
                return None;
            }
            Some(super::from_tm(&tm.assume_init()))
        }
    }

    pub(super) fn mktime(year: i32, month: i32, day: i32, hours: i32, minutes: i32, isdst: i32) -> i64 {
        // SAFETY: a zeroed `tm` is a valid one (its zone name a null pointer, which mktime only sets).
        unsafe {
            let mut tm = MaybeUninit::<libc::tm>::zeroed().assume_init();
            super::to_tm(&mut tm, year, month, day, hours, minutes, isdst);
            libc::mktime(&mut tm) as i64
        }
    }
}

/// Windows: a `TZ` written as a POSIX rule, read here; otherwise the C runtime's
/// `_localtime64_s` and `_mktime64`, from the system's zone (or a `TZ` of a name and an offset).
#[cfg(windows)]
mod sys {
    use super::{Local, zone::Zone};
    use std::mem::MaybeUninit;

    unsafe extern "C" {
        #[link_name = "_mktime64"]
        fn mktime64(tm: *mut libc::tm) -> i64;
    }

    pub(super) fn localtime(seconds: i64) -> Option<Local> {
        if let Some(zone) = Zone::from_env() {
            return Some(zone.localtime(seconds));
        }
        let seconds = seconds as libc::time_t;
        // SAFETY: localtime_s writes the broken-down time into `tm`, which outlives the call.
        unsafe {
            let mut tm = MaybeUninit::<libc::tm>::zeroed();
            if libc::localtime_s(tm.as_mut_ptr(), &seconds) != 0 {
                return None;
            }
            Some(super::from_tm(&tm.assume_init()))
        }
    }

    pub(super) fn mktime(year: i32, month: i32, day: i32, hours: i32, minutes: i32, isdst: i32) -> i64 {
        if let Some(zone) = Zone::from_env() {
            return zone.mktime(year, month, day, hours, minutes, isdst);
        }
        // SAFETY: a zeroed `tm` is a valid one, and _mktime64 reads and writes it only.
        unsafe {
            let mut tm = MaybeUninit::<libc::tm>::zeroed().assume_init();
            super::to_tm(&mut tm, year, month, day, hours, minutes, isdst);
            mktime64(&mut tm)
        }
    }
}

fn from_tm(tm: &libc::tm) -> Local {
    Local { year: tm.tm_year + 1900, month: (tm.tm_mon + 1) as u32, day: tm.tm_mday as u32, hours: tm.tm_hour as u32, minutes: tm.tm_min as u32, weekday: tm.tm_wday as u32 }
}

/// A local day and time into a `tm` for `mktime`, the month 1–12 and the seconds 0.
fn to_tm(tm: &mut libc::tm, year: i32, month: i32, day: i32, hours: i32, minutes: i32, isdst: i32) {
    tm.tm_year = year - 1900;
    tm.tm_mon = month - 1;
    tm.tm_mday = day;
    tm.tm_hour = hours;
    tm.tm_min = minutes;
    tm.tm_sec = 0;
    tm.tm_isdst = isdst;
}

/// The moment a local day and time stand for (`localTime`): the earlier of two when the clock
/// goes back, as `Date` takes it; None when there is no such moment (a day the month lacks, an
/// hour the clock skips forward).
pub(crate) fn local_time(year: i32, month: u32, day: u32, hours: u32, minutes: u32) -> Option<f64> {
    let wanted = |p: Local| (p.year, p.month, p.day, p.hours, p.minutes) == (year, month, day, hours, minutes);
    [-1, 0, 1]
        .into_iter()
        .map(|isdst| make_time(year, month, day as i32, hours, minutes, isdst))
        .filter(|at| wanted(local_parts(*at)))
        .reduce(f64::min)
}

/// The local midnight a day begins at (`midnightOf`).
pub(crate) fn midnight_of((year, month, day): (i32, u32, u32)) -> f64 {
    make_time(year, month, day as i32, 0, 0, -1)
}

/// The local day `days` after a day, by the calendar, never by 24 hours (a summer-time Sunday
/// has 23): `(year, month, day)`.
pub(crate) fn add_days(year: i32, month: u32, day: u32, days: i32) -> (i32, u32, u32) {
    let p = local_parts(make_time(year, month, day as i32 + days, 12, 0, -1));
    (p.year, p.month, p.day)
}

/// A calendar day's number, days since 1 January 1970, the same in every zone: days between two
/// local dates are whole (`dayNumber`).
pub(crate) fn day_number(year: i32, month: u32, day: u32) -> i64 {
    let y = i64::from(if month <= 2 { year - 1 } else { year });
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let of_era = y - era * 400;
    let of_year = (153 * ((i64::from(month) + 9) % 12) + 2) / 5 + i64::from(day) - 1;
    era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468
}
