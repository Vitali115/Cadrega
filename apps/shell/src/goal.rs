//! Shared timing for the composer, sidebar and completed turns.
use cadrega_core_client::{ConversationGoal, ConversationGoalStatus as Status};

pub fn visible(goal: &ConversationGoal) -> bool {
    matches!(goal.status, Status::Active | Status::Paused | Status::Blocked | Status::UsageLimited | Status::BudgetLimited)
}

pub fn label(status: Status) -> &'static str {
    match status {
        Status::Active => cadrega_i18n::t("composer.goal.active"),
        Status::Paused => cadrega_i18n::t("composer.goal.paused"),
        Status::Blocked => cadrega_i18n::t("composer.goal.blocked"),
        Status::UsageLimited => cadrega_i18n::t("composer.goal.usageLimited"),
        Status::BudgetLimited => cadrega_i18n::t("composer.goal.budgetLimited"),
        _ => "",
    }
}

pub fn duration(seconds: u64) -> String {
    let (a, b, unit, sub) = match seconds {
        0..60 => return format!("{seconds}s"),
        60..3600 => (seconds / 60, seconds % 60, "m", "s"),
        _ => (seconds / 3600, seconds / 60 % 60, "h", "m"),
    };
    if b == 0 { format!("{a}{unit}") } else { format!("{a}{unit} {b}{sub}") }
}

/// The core checkpoints active time at updatedAt, including on pause and edit.
pub fn clock(goal: &ConversationGoal, now: f64) -> (String, Option<f64>) {
    let active = goal.status == Status::Active;
    let elapsed = if active { (now - goal.updated_at as f64).max(0.) as u64 } else { 0 };
    let seconds = goal.time_used_seconds.saturating_add(elapsed / 1000);
    (duration(seconds), active.then_some(now + (1000 - elapsed % 1000) as f64))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_running_goals_advance_from_the_last_checkpoint() {
        let mut goal = ConversationGoal { objective: "Ship".into(), status: Status::Active, created_at: 1, updated_at: 5000,
            time_used_seconds: 59, token_budget: None, tokens_used: None, native: None };
        assert_eq!(clock(&goal, 5900.), ("59s".into(), Some(6000.)));
        assert_eq!(clock(&goal, 6000.).0, "1m");
        assert_eq!(clock(&goal, 19000.).0, "1m 13s");
        assert_eq!(duration(3900), "1h 5m");
        for status in [Status::Paused, Status::Blocked, Status::UsageLimited, Status::BudgetLimited, Status::Complete, Status::Unknown] {
            goal.status = status;
            assert_eq!(visible(&goal), !matches!(status, Status::Complete | Status::Unknown));
            assert_eq!(clock(&goal, 99000.), ("59s".into(), None));
        }
    }
}
