import CoreGraphics
import Foundation

// Home's three lists (Progetti · Attività · Per dopo), the swipe that goes from one to the
// next, and the reminders its rows offer. Pure values and functions, checked without a screen.

/// Home's three stops, in the desktop's order (apps/renderer sidebarView.ts `SIDEBAR_STOPS`).
public enum HomeList: String, CaseIterable, Identifiable, Sendable {
    case projects, activity, later
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .projects: "Progetti"
        case .activity: "Attività"
        case .later: "Per dopo"
        }
    }

    public var symbol: String {
        switch self {
        case .projects: "folder"
        case .activity: "bolt.horizontal"
        case .later: "bookmark"
        }
    }

    /// The list Home opens on the first time: what runs and what waits, at once.
    public static let initial: HomeList = .activity
    /// Where the last list shown is kept (`@AppStorage`).
    public static let storageKey = "home.list"

    /// The list a kept value names; anything else is the first one.
    public init(stored: String?) {
        self = stored.flatMap(HomeList.init(rawValue:)) ?? .initial
    }

    /// One stop to the right (`1`) or to the left (`-1`), none past the ends (`sidebarStep`).
    public func step(_ direction: Int) -> HomeList? {
        let all = Self.allCases
        guard let at = all.firstIndex(of: self) else { return nil }
        let next = at + (direction > 0 ? 1 : -1)
        return all.indices.contains(next) ? all[next] : nil
    }
}

/// Closing the drawer requires a long, flat pull left.
public enum SidebarSwipe {
    public static func closes(dx: CGFloat, dy: CGFloat, width: CGFloat) -> Bool {
        width > 0 && dx < -width * 0.25 && abs(dx) > abs(dy) * 2.2
    }
}

/// A heading of the sidebar and the chats under it.
public struct SidebarSection: Identifiable, Hashable, Sendable {
    public var id: String
    public var title: String
    /// Richiede input, «Ora»: said in amber.
    public var amber: Bool
    public var chats: [ChatEntry]

    public init(id: String, title: String, amber: Bool = false, chats: [ChatEntry]) {
        self.id = id
        self.title = title
        self.amber = amber
        self.chats = chats
    }
}

extension ChatStatus {
    /// The group's heading in the sidebar, the desktop's words (sidebarView.ts `STATUS_LABELS`).
    public var sidebarLabel: String { self == .inactive ? "Inattivo" : label }
}

extension LaterGroupID {
    /// «Per dopo»'s headings in the sidebar, under a switch that already says «Per dopo».
    public var sidebarLabel: String {
        switch self {
        case .due: "Ora"
        case .coming: "In programma"
        case .saved: "Salvati"
        }
    }

    /// The sidebar's order: what has come, what is coming, then what was only saved.
    public static let sidebarOrder: [LaterGroupID] = [.due, .coming, .saved]
}

public enum SidebarLists {
    /// Attività: the pinned chats first («Fissati»), then Richiede input, In corso and Completate
    /// (and Inattivo only when requested), each by its own moment; a pinned chat stands among the pinned alone.
    public static func activity(_ computers: [ComputerChats], includeInactive: Bool = false, includePinned: Bool = true) -> [SidebarSection] {
        var out: [SidebarSection] = []
        if includePinned {
            let pinned = ChatLists.projects(computers).pinned
            if !pinned.isEmpty { out.append(SidebarSection(id: "pinned", title: "Fissati", chats: pinned)) }
        }
        for group in ChatLists.activity(computers, includeInactive: includeInactive) {
            let chats = group.chats.filter { !$0.pinned }
            guard !chats.isEmpty else { continue }
            out.append(SidebarSection(id: group.id, title: group.status.sidebarLabel, amber: group.status == .attention, chats: chats))
        }
        return out
    }

    /// Per dopo: «Ora» (a reminder come), «In programma» (one still to come), «Salvati» (no time).
    public static func later(_ computers: [ComputerChats], now: Double) -> [SidebarSection] {
        let groups = ChatLists.later(computers, now: now)
        return LaterGroupID.sidebarOrder.compactMap { id in
            guard let group = groups.first(where: { $0.group == id }) else { return nil }
            return SidebarSection(id: "later-\(id.rawValue)", title: id.sidebarLabel, amber: id == .due, chats: group.chats)
        }
    }

    /// The switch's badge on «Per dopo»: how many are saved, and amber once a reminder has come.
    public static func laterBadge(_ count: LaterCount) -> (text: String, amber: Bool)? {
        guard count.saved > 0 else { return nil }
        return (count.due > 0 ? "\(count.due)" : "\(count.saved)", count.due > 0)
    }

    /// A chat that can be saved «Per dopo»: no Bot, no group, none archived (contracts `canSaveLater`).
    public static func canSaveLater(_ entry: ChatEntry, archived: Bool = false) -> Bool {
        !entry.conversation.isBotLike && !entry.conversation.isHiddenStarted && !archived
    }
}

// MARK: «Ricordamelo»

extension ChatLists {
    /// One of the row menu's reminders.
    public struct ReminderChoice: Identifiable, Hashable, Sendable {
        public var id: String
        public var label: String
        /// When it comes, ms since the epoch: always after the moment the menu opened.
        public var until: Double
    }

    /// What a reminder whose time went by while its menu stayed open says (laterMenu.ts `LATER_PASSED`).
    public static let reminderPassed = "Quell'ora è passata. Scegline un'altra."

    /// The row menu's reminders at `now`, in the person's own time zone: in one hour, this evening
    /// at 18:00, tomorrow morning at 9:00, next week (Monday at 9:00). One already past is left
    /// out (this evening, after six), and two that would ring on the same minute are one.
    public static func reminderChoices(now: Double, calendar: Calendar = .current) -> [ReminderChoice] {
        let today = Date(timeIntervalSince1970: now / 1000)
        let start = calendar.startOfDay(for: today)
        func at(daysAhead: Int, hour: Int) -> Double? {
            guard let day = calendar.date(byAdding: .day, value: daysAhead, to: start),
                  let date = calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day) else { return nil }
            return date.timeIntervalSince1970 * 1000
        }
        // Sunday is 1: the days to the next Monday, a whole week on a Monday.
        let weekday = calendar.component(.weekday, from: today)
        let toMonday = (2 - weekday + 7) % 7 == 0 ? 7 : (2 - weekday + 7) % 7
        let rows: [(String, String, Double?)] = [
            ("hour", "Tra 1 ora", now + 3_600_000),
            ("tonight", "Stasera (18:00)", at(daysAhead: 0, hour: 18)),
            ("tomorrow", "Domani mattina (09:00)", at(daysAhead: 1, hour: 9)),
            ("week", "Prossima settimana", at(daysAhead: toMonday, hour: 9)),
        ]
        var out: [ReminderChoice] = []
        for (id, label, until) in rows {
            guard let until, until > now else { continue }
            let minute = (until / 60_000).rounded(.down)
            guard !out.contains(where: { ($0.until / 60_000).rounded(.down) == minute }) else { continue }
            out.append(ReminderChoice(id: id, label: label, until: until))
        }
        return out
    }

    /// The moment a choice stands for when it is picked at `pickedAt`: an hour from then for the
    /// span, the day and time the menu showed for the others; nil once that time has gone by.
    public static func reminderUntil(_ choice: ReminderChoice, pickedAt: Double) -> Double? {
        if choice.id == "hour" { return pickedAt + 3_600_000 }
        return choice.until > pickedAt ? choice.until : nil
    }
}
