//! What Cadrega's sidebar shows, and in what order, as the web build decides it: the chats
//! grouped by project, status, date or provider, sorted, pinned, archived and filtered; the
//! Bots in their order; the rows' states, metadata and pull requests; the arrangement's
//! changes as operations. No drawing here: the native shell (apps/shell) draws what this
//! says, and the web build (apps/renderer/src/sidebarView.ts) is its reference.
//!
//! Checked against the TypeScript itself: `scripts/shell/write-sidebar-fixtures.mjs` runs
//! the web build's functions on varied chats and arrangements and writes what they answer
//! to `fixtures/sidebar.json`; `cargo test -p cadrega-sidebar` asks the same questions here
//! and compares, and a renderer test fails when the file is older than the TypeScript.
//!
//! ```ignore
//! let attention = attention(&state.approvals);
//! let list = build(&Inputs {
//!     conversations: &state.conversations,
//!     state: &arrangement,
//!     directory: &directory,
//!     attention: &attention,
//!     pull_requests: &pull_requests,
//!     now: now_ms(),
//!     held: &held,
//!     asked: &asked(&state.approvals),
//! });
//! for group in &list.groups { /* a project, Recents, or a status, date or provider */ }
//! ```
mod activity;
mod bots;
mod calendar;
mod collate;
mod deck;
mod end;
mod format;
mod held;
mod later;
mod ops;
mod orchestra;
mod preview;
mod pull_requests;
mod replica;
mod rows;
mod status;
mod view;

pub use activity::{ActivityTime, Asked, Waiting, WaitingFor, activity_at, activity_time, asked, running_time, waiting};
pub use bots::{bot_status, bot_unread, ordered_bots};
pub use calendar::{month_name, month_short, weekday_name, weekday_short, weekday_title, DateBucket, local_midnight, sidebar_date};
pub use collate::{compare_ids, compare_titles};
pub use deck::{DECK_EDGES, Deck, deck, fork_shows_computer};
pub use end::{ACTIVITY_GIVE_WAY, EndSign, EndSigns, GiveWay, PROJECTS_GIVE_WAY, activity_ends, projects_end};
pub use format::{age, basename, home_path, provider_label, relative_time};
pub use held::{HELD_REST, Held, HeldWithFront, Holds, NothingHeld};
pub use later::{
    CustomField, LATER_GROUPS, LATER_PRESETS, LATER_PUT_OFF, LaterCome, LaterCount, LaterCustom, LaterGroup, LaterGroupId, LaterHeld, LaterKept, LaterPreset, LaterPresetSetting, LaterRow,
    LaterTime, PresetDay, SIDEBAR_STOPS, SidebarStop, can_save_later, later_come, later_count, later_custom, later_due, later_group_of, later_groups, later_pick, later_presets, later_refusal_of, later_time, sidebar_step,
    sidebar_stop, stop_view,
};
pub use orchestra::{
    BUDGET_SIZES, BUDGET_WARNING, ChatState, capitalised, ended_not_well, ends_badly, for_the_person, memory_word, unread_by_starter, Indicator, Node, Orchestras, ScoreLine, ask_label, asking, budget_allowance, budget_label, count_label, dollar_label,
    failure_label, notes_label, priority_label, scores, spent_label, stalled_label, summary,
};
pub use ops::{
    ARCHIVED as ARCHIVED_LIMIT, LATER as LATER_LIMIT, LATER_NOTE, PINS as PINS_LIMIT, SIDEBAR_WIDTH, SidebarOp, ViewPatch, apply, later_note, later_of, merge, refusal as op_refusal,
};
pub use replica::Replica;
pub use preview::preview_text;
pub use pull_requests::{
    ChatPullRequest, PullRequest, PullRequestChecks, PullRequestState, PullRequestStatus, PullRequestVisual, PullRequests, current_pull_request,
    pull_request_status, pull_request_visual, read_pull_requests,
};
pub use rows::{Family, GroupShape, Row, RowContext, Variant, all_collapsed, family_open, group_shape, row};
pub use status::{RowStatus, SidebarStatus, Still, Tone, attention, own_status, row_status, run_id, group_run, sidebar_status, unseen_ending};
pub use view::{
    direction_labels, filter_labels, group_labels, Group, Inputs, List, NO_PROJECT, PROVIDER_LABELS, sort_labels, build, compare_activity, compare_chats, compare_in_group, families, family_of,
    filter_label, group_label, moveset_active, sort_chats, sort_label,
};
