//! Page lifetimes shared with the desktop helper. The checked-in contract names each delay,
//! its reason and the tool kinds proved to restore their complete state.
use cadrega_core_client::TabKind;
use serde::Deserialize;
use std::{sync::OnceLock, time::{Duration, Instant}};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Contract {
    delays: Delays,
    closable_tab_kinds: Kinds,
}

#[derive(Deserialize)]
struct Kinds { kinds: Vec<TabKind> }

#[derive(Deserialize)]
struct Delay { ms: u64 }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Delays {
    rest_after: Delay,
    pin_away: Delay,
    diff_away: Delay,
    settings_away: Delay,
    tab_away: Delay,
}

pub struct Policy {
    pub rest_after: Duration,
    pub pin_away: Duration,
    pub diff_away: Duration,
    pub settings_away: Duration,
    pub tab_away: Duration,
    pub closable_tab_kinds: Vec<TabKind>,
}

pub fn policy() -> &'static Policy {
    static POLICY: OnceLock<Policy> = OnceLock::new();
    POLICY.get_or_init(|| {
        let contract: Contract = serde_json::from_str(include_str!("../../../packages/contracts/src/surface-policy.json")).expect("surface policy contract");
        let cap = crate::shield::enabled().then(|| std::env::var("CADREGA_CHECK_SURFACE_DELAYS").ok()?.parse::<u64>().ok())
            .flatten().filter(|ms| *ms > 0).unwrap_or(u64::MAX);
        let delay = |d: Delay| Duration::from_millis(d.ms.min(cap));
        Policy {
            rest_after: delay(contract.delays.rest_after),
            pin_away: delay(contract.delays.pin_away),
            diff_away: delay(contract.delays.diff_away),
            settings_away: delay(contract.delays.settings_away),
            tab_away: delay(contract.delays.tab_away),
            closable_tab_kinds: contract.closable_tab_kinds.kinds,
        }
    })
}

/// A continuously unused page. Only a transition out of use starts its clock. A protected
/// page has no deadline, so there is no idle wake just to find that it is still protected.
#[derive(Default, Debug)]
pub struct Unused {
    since: Option<Instant>,
}

impl Unused {
    pub fn deadline(&mut self, used: bool, now: Instant, delay: Duration) -> Option<Instant> {
        if used { self.since = None; return None; }
        Some(*self.since.get_or_insert(now) + delay)
    }
}
