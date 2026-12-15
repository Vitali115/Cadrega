//! A clock set back across midnight (`later_time`, «Per dopo»): St. John's on 1 November 2009, when
//! at 0:01 the clocks went back to 23:01 of the day before. A moment still to come can then stand
//! on an earlier date than now: it is said «today», and the row wakes at it, never in the past
//! (sidebarView.later.test.ts asks the TypeScript the same). Its own test binary: the zone is set
//! once, for this process alone.
use cadrega_core_client::Later;
use cadrega_sidebar::later_time;

#[cfg(unix)]
unsafe extern "C" {
    #[link_name = "tzset"]
    fn libc_tzset();
}

#[test]
fn a_moment_to_come_on_an_earlier_date_is_today_and_wakes_at_it() {
    // Safe here: this binary has one test, and nothing else reads the environment.
    unsafe {
        #[cfg(unix)]
        {
            std::env::set_var("TZ", "America/St_Johns");
            libc_tzset();
        }
        // Windows' C library knows no zone names: the rule St. John's kept from 2007 to 2010.
        #[cfg(windows)]
        std::env::set_var("TZ", "NST3:30NDT,M3.2.0/0:01,M11.1.0/0:01");
    }
    let now = 1_257_042_630_000.; // 2009-11-01 02:30:30 UTC, 00:00:30 local
    let until = 1_257_042_720_000.; // 2009-11-01 02:32:00 UTC, 23:02 local of the 31st
    let time = later_time(&Later { id: "a".into(), at: now - 3_600_000., until: Some(until), note: None }, now, None);
    assert_eq!((time.text.as_str(), time.amber, time.next), ("today 23:02", false, Some(until)));
    assert!(time.next.unwrap() > now);
}
