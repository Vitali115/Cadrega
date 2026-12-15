//! A chat's pull requests, as the core finds them on GitHub and pushes them
//! (packages/contracts/src/pull-requests.ts): the one a row shows, and the state its glyph
//! is drawn in. Only what the sidebar reads is typed; a list that does not read is left out
//! rather than failing the others.
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::collections::BTreeMap;

/// Every chat that has pull requests, with its list, newest first (`PullRequestMap`).
pub type PullRequests = BTreeMap<String, Vec<ChatPullRequest>>;

/// The bootstrap's map, or a `pullRequests` push's, as the core sends them.
pub fn read_pull_requests(map: &BTreeMap<String, Vec<Value>>) -> PullRequests {
    map.iter()
        .map(|(id, list)| (id.clone(), list.iter().filter_map(|value| ChatPullRequest::deserialize(value).ok()).collect()))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPullRequest {
    /// "branch", "created", "agent" or "manual".
    #[serde(default)]
    pub source: String,
    /// Linked, and not read from GitHub yet: only its address, number and repository are known.
    #[serde(default)]
    pub pending: bool,
    /// The branch it was found on, when the core says (else its own `head_branch`).
    #[serde(default)]
    pub branch: Option<String>,
    pub pull_request: PullRequest,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub url: String,
    #[serde(default)]
    pub repository: String,
    pub number: u64,
    #[serde(default)]
    pub title: String,
    /// The branch it asks to merge: one of the branch a chat's folder is on sits under that
    /// branch in the chat's Riepilogo.
    #[serde(default)]
    pub head_branch: String,
    #[serde(default)]
    pub state: PullRequestState,
    #[serde(default)]
    pub is_draft: bool,
    #[serde(default)]
    pub updated_at: Option<f64>,
    #[serde(default)]
    pub synced_at: f64,
    /// Absent when its checks have not been read; read, and none (null), is another thing.
    #[serde(default, deserialize_with = "present")]
    pub checks: Option<Option<PullRequestChecks>>,
    /// "mergeable", "conflicting" or "unknown".
    #[serde(default)]
    pub mergeable: Option<String>,
    /// GitHub's mergeStateStatus.
    #[serde(default)]
    pub merge_state: Option<String>,
}

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PullRequestState {
    #[default]
    Open,
    Closed,
    Merged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PullRequestChecks {
    Passing,
    Pending,
    Failing,
}

/// What the labels say: a draft apart from an open one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PullRequestStatus {
    Open,
    Draft,
    Merged,
    Closed,
}

/// The glyph's state: an open pull request read with its checks is ready or successful
/// (green), in progress (yellow) or failing (red); without them it is plain open.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PullRequestVisual {
    Open,
    Draft,
    Merged,
    Closed,
    Ready,
    Successful,
    InProgress,
    Failing,
}

impl PullRequestVisual {
    /// As the TypeScript names it.
    pub fn id(self) -> &'static str {
        match self {
            PullRequestVisual::Open => "open",
            PullRequestVisual::Draft => "draft",
            PullRequestVisual::Merged => "merged",
            PullRequestVisual::Closed => "closed",
            PullRequestVisual::Ready => "ready",
            PullRequestVisual::Successful => "successful",
            PullRequestVisual::InProgress => "in_progress",
            PullRequestVisual::Failing => "failing",
        }
    }
}

pub fn pull_request_status(pr: &PullRequest) -> PullRequestStatus {
    match pr.state {
        PullRequestState::Open if pr.is_draft => PullRequestStatus::Draft,
        PullRequestState::Open => PullRequestStatus::Open,
        PullRequestState::Closed => PullRequestStatus::Closed,
        PullRequestState::Merged => PullRequestStatus::Merged,
    }
}

/// Codex's reading, with "can merge" read as a clean merge state (`pullRequestVisual`).
pub fn pull_request_visual(pr: &PullRequest) -> PullRequestVisual {
    let status = pull_request_status(pr);
    let checks = match (status, pr.checks) {
        (PullRequestStatus::Open, Some(checks)) => checks,
        (PullRequestStatus::Open, None) => return PullRequestVisual::Open,
        (PullRequestStatus::Draft, _) => return PullRequestVisual::Draft,
        (PullRequestStatus::Merged, _) => return PullRequestVisual::Merged,
        (PullRequestStatus::Closed, _) => return PullRequestVisual::Closed,
    };
    let can_merge = pr.mergeable.as_deref() == Some("mergeable") && matches!(pr.merge_state.as_deref(), Some("CLEAN" | "HAS_HOOKS" | "UNSTABLE"));
    if pr.mergeable.as_deref() == Some("conflicting") || checks == Some(PullRequestChecks::Failing) {
        return PullRequestVisual::Failing;
    }
    if checks == Some(PullRequestChecks::Passing) && !can_merge {
        return PullRequestVisual::Successful;
    }
    if can_merge { PullRequestVisual::Ready } else { PullRequestVisual::InProgress }
}

/// The one a chat shows when it has room for one: the open one ready for review updated
/// last, else any open one, else the one updated last (`currentPullRequest`).
pub fn current_pull_request(list: Option<&[ChatPullRequest]>) -> Option<&ChatPullRequest> {
    let list = list.filter(|list| !list.is_empty())?;
    let updated = |c: &ChatPullRequest| c.pull_request.updated_at.unwrap_or(c.pull_request.synced_at);
    let mut sorted: Vec<&ChatPullRequest> = list.iter().collect();
    // Stable, as Array#toSorted is: the same time keeps the list's order.
    sorted.sort_by(|a, b| updated(b).total_cmp(&updated(a)));
    let open = |c: &ChatPullRequest| c.pull_request.state == PullRequestState::Open;
    let ready = sorted.iter().find(|c| open(c) && !c.pull_request.is_draft);
    ready.or_else(|| sorted.iter().find(|c| open(c))).or(sorted.first()).copied()
}
