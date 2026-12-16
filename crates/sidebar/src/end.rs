//! A row's end as a system (the guideline's fine-riga): which signs, in what order, what the
//! pointer changes, and what gives way when there is no room (`projectsEnd`, `activityEnds` and
//! the give-way lists in sidebarView.ts). The views measure; the order and the giving way are
//! decided here.

/// A sign at a row's end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndSign {
    /// Saved «Per dopo»: the bookmark, amber once its reminder has come (`later_due`).
    Later,
    PullRequest,
    /// The Computer the chat lives on, when not this Mac.
    Computer,
    /// The chat's menu button («⋯»), under the pointer: the actions are in its menu.
    Actions,
    Goal,
    Orchestra,
    /// Projects: a fork's age, or an original's «+N» or forks' count, on the right thread.
    Tail,
}

impl EndSign {
    /// As the TypeScript names it.
    pub fn id(self) -> &'static str {
        match self {
            EndSign::Later => "later",
            EndSign::PullRequest => "pull-request",
            EndSign::Computer => "computer",
            EndSign::Actions => "actions",
            EndSign::Goal => "goal",
            EndSign::Orchestra => "orchestra",
            EndSign::Tail => "tail",
        }
    }
}

/// The signs a row has to show at its end.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct EndSigns {
    /// Saved «Per dopo».
    pub later: bool,
    pub pull_request: bool,
    pub computer: bool,
    pub goal: bool,
    pub orchestra: bool,
    /// Projects only.
    pub tail: bool,
}

/// Projects' row end, left to right: bookmark · pull request · Computer · Orchestra · tail, the
/// tail on the right thread (ages make one column). Under the pointer only the pull request gives
/// way: the menu button («⋯») takes its place, left of the Computer; the bookmark, the Computer,
/// Orchestra and the tail stay where they are at rest.
pub fn projects_end(has: EndSigns, hovered: bool) -> Vec<EndSign> {
    let mut out = Vec::with_capacity(5);
    if has.later {
        out.push(EndSign::Later);
    }
    if hovered {
        out.push(EndSign::Actions);
    } else if has.pull_request {
        out.push(EndSign::PullRequest);
    }
    if has.computer {
        out.push(EndSign::Computer);
    }
    if has.goal { out.push(EndSign::Goal); }
    if has.orchestra {
        out.push(EndSign::Orchestra);
    }
    if has.tail {
        out.push(EndSign::Tail);
    }
    out
}

/// Activity's two line ends. The first, on the right thread after the title: the Computer the chat
/// lives on; under the pointer the menu button («⋯») comes left of it, the Computer staying where
/// it is. The second, after the project's name and the time: bookmark · pull request · Orchestra,
/// always last; the pointer changes nothing there.
pub fn activity_ends(has: EndSigns, hovered: bool) -> (Vec<EndSign>, Vec<EndSign>) {
    let mut first = Vec::with_capacity(2);
    if hovered {
        first.push(EndSign::Actions);
    }
    if has.computer {
        first.push(EndSign::Computer);
    }
    let mut second = Vec::with_capacity(3);
    if has.later {
        second.push(EndSign::Later);
    }
    if has.pull_request {
        second.push(EndSign::PullRequest);
    }
    if has.goal { second.push(EndSign::Goal); }
    if has.orchestra {
        second.push(EndSign::Orchestra);
    }
    (first, second)
}

/// What gives way, one step at a time, when there is no room.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GiveWay {
    /// The bookmark of a chat saved «Per dopo» goes, first.
    Later,
    /// The pull request's number goes; its glyph stays.
    PullRequestNumber,
    /// Orchestra's number goes; its square stays.
    OrchestraNumber,
    /// The whole pull request goes.
    PullRequest,
    /// Activity: Richiede input's time loses its framing words (`ActivityTime::short`).
    TimeWords,
    GoalTime,
    Goal,
}

impl GiveWay {
    pub fn id(self) -> &'static str {
        match self {
            GiveWay::Later => "later",
            GiveWay::PullRequestNumber => "pull-request-number",
            GiveWay::OrchestraNumber => "orchestra-number",
            GiveWay::PullRequest => "pull-request",
            GiveWay::GoalTime => "goal-time",
            GiveWay::Goal => "goal",
            GiveWay::TimeWords => "time-words",
        }
    }
}

/// Projects: a step at a time while the title would be cut and narrower than its minimum (96): the
/// bookmark, then the pull request's number, then Orchestra's, then the whole pull request. The
/// tail, the Computer, Orchestra's square and the state mark never go, and no sign is ever cut.
pub const PROJECTS_GIVE_WAY: [GiveWay; 6] = [GiveWay::Later, GiveWay::PullRequestNumber, GiveWay::OrchestraNumber, GiveWay::PullRequest, GiveWay::GoalTime, GiveWay::Goal];
/// Activity's second line: a step at a time while the project's name would be cut below its share
/// of the line (45 %): Projects' four, then, last, Richiede input's time without its framing words
/// («approval · 3m»). The name and the time never go: only the name grows shorter.
pub const ACTIVITY_GIVE_WAY: [GiveWay; 7] = [GiveWay::Later, GiveWay::PullRequestNumber, GiveWay::OrchestraNumber, GiveWay::PullRequest, GiveWay::TimeWords, GiveWay::GoalTime, GiveWay::Goal];

#[cfg(test)]
mod tests {
    use super::*;
    use EndSign::*;

    #[test]
    fn both_views_give_way_in_the_one_order_and_activity_last_shortens_its_time() {
        // The bookmark first, before the pull request's number.
        let order = [GiveWay::Later, GiveWay::PullRequestNumber, GiveWay::OrchestraNumber, GiveWay::PullRequest];
        assert_eq!(PROJECTS_GIVE_WAY[..4], order);
        assert_eq!(PROJECTS_GIVE_WAY[4..], [GiveWay::GoalTime, GiveWay::Goal]);
        assert_eq!(ACTIVITY_GIVE_WAY[5..], PROJECTS_GIVE_WAY[4..]);
        let both = EndSigns { goal: true, orchestra: true, ..Default::default() };
        assert_eq!(projects_end(both, true), [Actions, Goal, Orchestra]);
        assert_eq!(activity_ends(both, true).1, [Goal, Orchestra]);
        assert_eq!(ACTIVITY_GIVE_WAY[..4], order);
        assert_eq!(ACTIVITY_GIVE_WAY[4], GiveWay::TimeWords);
    }

    #[test]
    fn projects_end_in_its_order_and_under_the_pointer() {
        let all = EndSigns { later: false, pull_request: true, computer: true, goal: false, orchestra: true, tail: true };
        assert_eq!(projects_end(all, false), [PullRequest, Computer, Orchestra, Tail]);
        // Under the pointer only the pull request gives way, to the menu button; the Computer stays.
        assert_eq!(projects_end(all, true), [Actions, Computer, Orchestra, Tail]);
        assert_eq!(projects_end(EndSigns { computer: false, ..all }, true), [Actions, Orchestra, Tail]);
        assert_eq!(projects_end(EndSigns::default(), false), []);
        assert_eq!(projects_end(EndSigns { tail: true, ..EndSigns::default() }, true), [Actions, Tail]);
        // A saved chat's bookmark is the first sign, and stays under the pointer.
        let saved = EndSigns { later: true, ..all };
        assert_eq!(projects_end(saved, false), [Later, PullRequest, Computer, Orchestra, Tail]);
        assert_eq!(projects_end(saved, true), [Later, Actions, Computer, Orchestra, Tail]);
        assert_eq!(projects_end(EndSigns { later: true, ..EndSigns::default() }, false), [Later]);
    }

    #[test]
    fn activity_ends_say_the_computer_on_the_first_line_and_orchestra_last() {
        let all = EndSigns { later: false, pull_request: true, computer: true, goal: false, orchestra: true, tail: false };
        assert_eq!(activity_ends(all, false), (vec![Computer], vec![PullRequest, Orchestra]));
        assert_eq!(activity_ends(all, true), (vec![Actions, Computer], vec![PullRequest, Orchestra]));
        let here = EndSigns { computer: false, ..all };
        assert_eq!(activity_ends(here, false), (vec![], vec![PullRequest, Orchestra]));
        assert_eq!(activity_ends(EndSigns { pull_request: false, ..all }, false).1, [Orchestra]);
        // The bookmark leads the second line, after the project's name and the time.
        assert_eq!(activity_ends(EndSigns { later: true, ..all }, true), (vec![Actions, Computer], vec![Later, PullRequest, Orchestra]));
    }
}
