import Foundation

// The chat lists of the Chat tab, as the desktop sidebar builds them (crates/sidebar: status.rs,
// view.rs, activity.rs, later.rs), over the chats of every Computer connected. Pure functions of
// the chats, the arrangements and a clock the caller reads.

/// A chat with the Computer it lives on: what the lists show and open.
public struct ChatRef: Hashable, Sendable, Codable {
    public var computerID: String
    public var conversationID: String
    public init(computerID: String, conversationID: String) {
        self.computerID = computerID
        self.conversationID = conversationID
    }
}

/// Activity's groups, in their order (status.rs `SidebarStatus`).
public enum ChatStatus: String, CaseIterable, Sendable, Hashable {
    /// Waiting for the person: an approval or a question.
    case attention
    case running
    /// Its last turn ended and nobody has looked yet.
    case done
    case inactive

    public var label: String {
        switch self {
        case .attention: "Richiede input"
        case .running: "In corso"
        case .done: "Completate"
        case .inactive: "Inattive"
        }
    }
}

/// One Computer's part of the lists: its chats, its arrangement, its open approvals.
public struct ComputerChats: Sendable {
    public var computerID: String
    public var computerName: String
    public var conversations: [Conversation]
    public var sidebar: SidebarState
    public var approvals: [Approval]
    /// Home and the drawer list only starters. All conversations still contribute to their trees.
    public var topLevelOnly = false
    public var pullRequests: PullRequestMap
    public var pulses: [String: BotPulse]
    public init(computerID: String, computerName: String, conversations: [Conversation], sidebar: SidebarState, approvals: [Approval], pullRequests: PullRequestMap = [:], pulses: [String: BotPulse] = [:]) {
        self.computerID = computerID
        self.computerName = computerName
        self.conversations = conversations
        self.sidebar = sidebar
        self.approvals = approvals
        self.pullRequests = pullRequests
        self.pulses = pulses
    }
}

/// A row of a list.
public struct ChatEntry: Identifiable, Hashable, Sendable {
    public var computerID: String
    public var computerName: String
    public var conversation: Conversation
    public var status: ChatStatus
    public var pinned: Bool
    public var later: LaterEntry?
    /// Since when its oldest open approval waits, and whether it asks leave (a permission).
    public var askedSince: Double?
    public var asksPermission: Bool
    /// The pull request it shows when it has room for one, and how many it has.
    public var pullRequest: PullRequest? = nil
    public var pullRequests = 0
    /// Orchestra's mark, when its agent started chats, and those chats under it, depth first.
    public var orchestra: OrchestraIndicator? = nil
    public var started: [StartedChat] = []

    public var id: String { "\(computerID)/\(conversation.id)" }
    public var ref: ChatRef { ChatRef(computerID: computerID, conversationID: conversation.id) }
}

public struct ProjectGroup: Identifiable, Hashable, Sendable {
    public var id: String
    public var computerID: String
    public var computerName: String
    /// nil: Recenti, the chats without a project.
    public var cwd: String?
    public var label: String
    public var chats: [ChatEntry]
    public var pinnedProject: Bool
}

public struct ProjectsList: Sendable {
    public var pinned: [ChatEntry]
    public var groups: [ProjectGroup]
}

public struct ActivityGroup: Identifiable, Hashable, Sendable {
    public var status: ChatStatus
    public var chats: [ChatEntry]
    public var id: String { status.rawValue }
}

/// «Per dopo»'s groups (later.rs `LaterGroupId`), in their order.
public enum LaterGroupID: String, CaseIterable, Sendable {
    /// «Ora»: the reminder has come and nobody took it yet.
    case due
    /// «Per dopo»: saved without a time.
    case saved
    /// «In arrivo»: a reminder still to come.
    case coming

    public var label: String {
        switch self {
        case .due: "Ora"
        case .saved: "Per dopo"
        case .coming: "In arrivo"
        }
    }
}

public struct LaterGroup: Identifiable, Hashable, Sendable {
    public var group: LaterGroupID
    public var chats: [ChatEntry]
    public var id: String { group.rawValue }
}

/// The switch's number and amber dot (later.rs `LaterCount`).
public struct LaterCount: Equatable, Sendable {
    public var saved: Int
    public var due: Int
    /// When the next reminder comes: the one moment the switch must wake at.
    public var next: Double?
}

public enum ChatLists {
    /// Its last turn ended after the person last saw it.
    static func unseenEnding(_ c: Conversation) -> Bool { c.unseen && (c.bot == nil || c.turnEndedAt != nil) }

    /// The chat's own state (status.rs `own_status`), then Richiede input while a chat its agent started asks.
    public static func status(_ c: Conversation, attention: Set<String>) -> ChatStatus {
        let own: ChatStatus
        if c.state == .approval || attention.contains(c.id) {
            own = .attention
        } else if c.runID != nil || c.state == .running || c.state == .cancelling {
            own = .running
        } else if unseenEnding(c) {
            own = .done
        } else {
            own = c.orchestraAtWork ? .running : .inactive
        }
        return own != .attention && !c.orchestraAsks.isEmpty ? .attention : own
    }

    /// A row of the lists: no Bot, group, hidden started chat, archived chat or chat of a hidden project (view.rs `eligible`).
    static func eligible(_ c: Conversation, _ state: SidebarState, archived: Set<String>, hidden: Set<String>) -> Bool {
        !c.isBotLike && !c.isHiddenStarted && c.botDeletedAt == nil && !archived.contains(c.id) && (c.projectless || !hidden.contains(c.cwd))
    }

    /// Every listed chat of every Computer, as rows.
    public static func entries(_ computers: [ComputerChats]) -> [ChatEntry] {
        computers.flatMap { computer -> [ChatEntry] in
            let archived = Set(computer.sidebar.archived)
            let hidden = Set(computer.sidebar.hiddenProjects)
            let pinned = Set(computer.sidebar.pinned)
            var asked: [String: Approval] = [:]
            for approval in computer.approvals where asked[approval.conversationID] == nil { asked[approval.conversationID] = approval }
            let attention = Set(asked.keys)
            let children = OrchestraTree.children(computer.conversations)
            let marks = children.isEmpty ? [:] : OrchestraTree.indicators(computer.conversations)
            let asking = OrchestraTree.asking(computer.conversations)
            return computer.conversations
                .filter { (!computer.topLevelOnly || $0.orchestra == nil) && eligible($0, computer.sidebar, archived: archived, hidden: hidden) }
                .map { c in
                    ChatEntry(
                        computerID: computer.computerID, computerName: computer.computerName, conversation: c,
                        status: status(c, attention: attention), pinned: pinned.contains(c.id), later: computer.sidebar.laterEntry(c.id),
                        askedSince: asked[c.id]?.createdAt, asksPermission: asked[c.id]?.isPermission ?? false,
                        pullRequest: PullRequests.current(computer.pullRequests[c.id])?.pullRequest, pullRequests: computer.pullRequests[c.id]?.count ?? 0,
                        orchestra: marks[c.id], started: marks[c.id] == nil ? [] : OrchestraTree.started(under: c.id, children: children, asking: asking))
                }
        }
    }

    static func newestFirst(_ a: ChatEntry, _ b: ChatEntry) -> Bool {
        if a.conversation.updatedAt != b.conversation.updatedAt { return a.conversation.updatedAt > b.conversation.updatedAt }
        return a.id < b.id
    }

    // MARK: Projects

    /// Pinned chats first, then each Computer's project folders in its order (pinned projects, those
    /// never placed, then the order the person made), then its Recenti (view.rs `build`, by project).
    public static func projects(_ computers: [ComputerChats]) -> ProjectsList {
        var pinned: [ChatEntry] = []
        var groups: [ProjectGroup] = []
        for computer in computers {
            let rows = entries([computer])
            let byID = Dictionary(rows.map { ($0.conversation.id, $0) }, uniquingKeysWith: { a, _ in a })
            pinned += computer.sidebar.pinned.compactMap { byID[$0] }
            var folders: [String: [ChatEntry]] = [:]
            var recent: [ChatEntry] = []
            for row in rows where !row.pinned {
                if row.conversation.projectless { recent.append(row) } else { folders[row.conversation.cwd, default: []].append(row) }
            }
            let placed = Set(computer.sidebar.projectOrder)
            let unplaced = folders.keys.filter { !placed.contains($0) }.sorted { a, b in
                let newest = { (cwd: String) in folders[cwd]?.map(\.conversation.updatedAt).max() ?? 0 }
                return newest(a) != newest(b) ? newest(a) > newest(b) : a < b
            }
            var rank: [String: Int] = [:]
            for cwd in computer.sidebar.pinnedProjects + unplaced + computer.sidebar.projectOrder where rank[cwd] == nil { rank[cwd] = rank.count }
            let pinnedProjects = Set(computer.sidebar.pinnedProjects)
            let ordered = folders.keys.sorted { (rank[$0] ?? .max, $0) < (rank[$1] ?? .max, $1) }
            for cwd in ordered {
                groups.append(ProjectGroup(
                    id: "\(computer.computerID)|\(cwd)", computerID: computer.computerID, computerName: computer.computerName, cwd: cwd,
                    label: (cwd as NSString).lastPathComponent, chats: (folders[cwd] ?? []).sorted(by: newestFirst), pinnedProject: pinnedProjects.contains(cwd)))
            }
            if !recent.isEmpty {
                groups.append(ProjectGroup(
                    id: "\(computer.computerID)|recent", computerID: computer.computerID, computerName: computer.computerName, cwd: nil,
                    label: "Recenti", chats: recent.sorted(by: newestFirst), pinnedProject: false))
            }
        }
        return ProjectsList(pinned: pinned, groups: groups)
    }

    // MARK: Activity

    /// The moment a chat's place in its Activity group counts from (activity.rs `activity_at`).
    public static func activityAt(_ entry: ChatEntry) -> Double {
        let c = entry.conversation
        switch entry.status {
        case .attention:
            if let since = entry.askedSince { return since }
            if c.state != .approval, let oldest = c.orchestraAsks.map(\.at).min() { return oldest }
            return c.updatedAt
        case .running: return c.turnStartedAt ?? c.updatedAt
        case .done: return c.turnEndedAt ?? c.updatedAt
        case .inactive: return c.updatedAt
        }
    }

    /// Richiede input, In corso, Completate, Inattive; each by its own moment, the latest first.
    public static func activity(_ computers: [ComputerChats], includeInactive: Bool = true) -> [ActivityGroup] {
        let rows = entries(computers)
        return ChatStatus.allCases.compactMap { status in
            guard includeInactive || status != .inactive else { return nil }
            let chats = rows.filter { $0.status == status }.sorted { a, b in
                let (x, y) = (activityAt(a), activityAt(b))
                return x != y ? x > y : a.id < b.id
            }
            return chats.isEmpty ? nil : ActivityGroup(status: status, chats: chats)
        }
    }

    /// A row's time in Activity, said for its group (activity.rs `activity_time`), and whether it is amber.
    public static func activityTime(_ entry: ChatEntry, now: Double) -> (text: String, amber: Bool) {
        let since = entry.status == .inactive ? (entry.conversation.turnEndedAt ?? entry.conversation.updatedAt) : activityAt(entry)
        let seconds = max(0, Int(((now - since) / 1000).rounded(.down)))
        switch entry.status {
        case .running:
            return (runningTime(seconds), false)
        case .attention:
            let what: String
            if entry.askedSince != nil || entry.conversation.state == .approval {
                what = entry.asksPermission ? "attende approvazione" : "attende te"
            } else if entry.conversation.orchestraAsks.count == 1 {
                what = "1 risposta richiesta"
            } else if entry.conversation.orchestraAsks.count > 1 {
                what = "\(entry.conversation.orchestraAsks.count) risposte richieste"
            } else {
                what = "attende te"
            }
            return ("\(what) · \(age(seconds))", true)
        case .done:
            let word = entry.conversation.state == .failed ? "fallita" : entry.conversation.state == .interrupted ? "fermata" : "finita"
            return (seconds < 60 ? "\(word) ora" : "\(word) \(age(seconds)) fa", false)
        case .inactive:
            return (seconds < 60 ? "ora" : "\(age(seconds)) fa", false)
        }
    }

    /// A turn's running time to the second: "49s", "4m 12s", "1h 02m 05s" (`running_time`).
    public static func runningTime(_ s: Int) -> String {
        switch s {
        case ..<60: return "\(s)s"
        case ..<3600: return "\(s / 60)m \(String(format: "%02d", s % 60))s"
        default: return "\(s / 3600)h \(String(format: "%02d", (s % 3600) / 60))m \(String(format: "%02d", s % 60))s"
        }
    }

    /// An age in the fewest characters (format.rs `age`): "45s", "12m", "3h", "2d", "1w", "4mo", "1y".
    public static func age(_ s: Int) -> String {
        if s < 60 { return "\(s)s" }
        let m = s / 60
        if m < 60 { return "\(m)m" }
        let h = m / 60
        if h < 24 { return "\(h)h" }
        let d = h / 24
        switch d {
        case ..<7: return "\(d)d"
        case ..<30: return "\(d / 7)w"
        case ..<365: return "\(d / 30)mo"
        default: return "\(d / 365)y"
        }
    }

    // MARK: Per dopo

    /// The group an entry stands in at a moment (`later_group_of`).
    public static func laterGroup(_ entry: LaterEntry, at now: Double) -> LaterGroupID {
        guard let until = entry.until else { return .saved }
        return until <= now ? .due : .coming
    }

    /// The saved chats the lists show: «Ora» the most recently come first; «Per dopo» the most
    /// recently saved first; «In arrivo» the soonest first; ties by id (later.rs `later_groups`).
    public static func later(_ computers: [ComputerChats], now: Double) -> [LaterGroup] {
        let rows = entries(computers).filter { $0.later != nil }
        return LaterGroupID.allCases.compactMap { group in
            let chats = rows.filter { laterGroup($0.later!, at: now) == group }.sorted { a, b in
                let (x, y) = (a.later!, b.later!)
                let order: (Double, Double)
                switch group {
                case .due: order = (y.until ?? 0, x.until ?? 0)
                case .saved: order = (y.at, x.at)
                case .coming: order = (x.until ?? 0, y.until ?? 0)
                }
                return order.0 != order.1 ? order.0 < order.1 : a.id < b.id
            }
            return chats.isEmpty ? nil : LaterGroup(group: group, chats: chats)
        }
    }

    /// How many chats are saved, how many reminders have come, and when the next comes (`later_count`).
    public static func laterCount(_ computers: [ComputerChats], now: Double) -> LaterCount {
        let saved = entries(computers).compactMap(\.later)
        return LaterCount(
            saved: saved.count, due: saved.filter { ($0.until ?? .infinity) <= now }.count,
            next: saved.compactMap(\.until).filter { $0 > now }.min())
    }

    /// A row's time in «Per dopo» (`later_time`): saved without a time, how long ago; a reminder to
    /// come, when; a reminder come, in amber, since when.
    public static func laterTime(_ entry: LaterEntry, now: Double, calendar: Calendar = .current) -> (text: String, amber: Bool) {
        guard let until = entry.until else {
            let s = max(0, Int((now - entry.at) / 1000))
            return (s < 60 ? "salvata ora" : "salvata \(age(s)) fa", false)
        }
        if until <= now {
            let s = max(0, Int((now - until) / 1000))
            return (s < 60 ? "ora" : "\(age(s)) fa", true)
        }
        let from = Date(timeIntervalSince1970: now / 1000), to = Date(timeIntervalSince1970: until / 1000)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: from), to: calendar.startOfDay(for: to)).day ?? 0
        let time = to.formatted(.dateTime.hour(.defaultDigits(amPM: .omitted)).minute(.twoDigits).locale(Locale(identifier: "it_IT")))
        switch days {
        case ...0: return ("oggi \(time)", false)
        case 1: return ("domani \(time)", false)
        case 2...6: return ("\(to.formatted(.dateTime.weekday(.abbreviated).locale(Locale(identifier: "it_IT")))) \(time)", false)
        default: return ("\(to.formatted(.dateTime.day().month(.abbreviated).locale(Locale(identifier: "it_IT")))) \(time)", false)
        }
    }

    /// One of «Ricordamelo»'s rows (later.rs `LaterPreset`).
    public struct LaterPreset: Identifiable, Hashable, Sendable {
        public var id: String
        public var label: String
        public var when: String
        public var until: Double
    }

    /// «Ricordamelo»'s rows at `now`: in 1 hour, in 3 hours, this evening 18:00, tomorrow 9:00, next
    /// Monday 9:00; soonest first, a time already past left out, one row per minute (`later_presets`).
    public static func laterPresets(now: Double, calendar: Calendar = .current) -> [LaterPreset] {
        let today = Date(timeIntervalSince1970: now / 1000)
        let clock = { (date: Date) -> String in
            let parts = calendar.dateComponents([.hour, .minute], from: date)
            return "\(parts.hour ?? 0):\(String(format: "%02d", parts.minute ?? 0))"
        }
        let weekdays = ["Domenica", "Lunedì", "Martedì", "Mercoledì", "Giovedì", "Venerdì", "Sabato"]
        let short = ["dom", "lun", "mar", "mer", "gio", "ven", "sab"]
        var rows: [LaterPreset] = []
        for minutes in [60, 180] {
            let date = today.addingTimeInterval(Double(minutes) * 60)
            let sameDay = calendar.isDate(date, inSameDayAs: today)
            let weekday = calendar.component(.weekday, from: date) - 1
            rows.append(LaterPreset(
                id: "after:\(minutes)", label: "Fra \(minutes / 60) \(minutes == 60 ? "ora" : "ore")",
                when: sameDay ? clock(date) : "\(short[weekday]) \(clock(date))", until: now + Double(minutes) * 60_000))
        }
        let todayWeekday = calendar.component(.weekday, from: today) - 1
        let fixed: [(id: String, ahead: Int, hour: Int)] = [
            ("at:today:18:00", 0, 18), ("at:tomorrow:09:00", 1, 9), ("at:monday:09:00", { let n = (1 + 7 - todayWeekday) % 7; return n == 0 ? 7 : n }(), 9),
        ]
        for preset in fixed {
            guard let day = calendar.date(byAdding: .day, value: preset.ahead, to: calendar.startOfDay(for: today)),
                  let date = calendar.date(bySettingHour: preset.hour, minute: 0, second: 0, of: day) else { continue }
            let until = date.timeIntervalSince1970 * 1000
            guard until > now else { continue }
            let weekday = calendar.component(.weekday, from: date) - 1
            let label: String
            switch preset.ahead {
            case 0: label = preset.hour < 12 ? "Stamattina" : preset.hour < 17 ? "Oggi pomeriggio" : "Stasera"
            case 1: label = "Domani"
            case 7: label = "\(weekdays[weekday]) \(weekday == 0 ? "prossima" : "prossimo")"
            default: label = weekdays[weekday]
            }
            rows.append(LaterPreset(id: preset.id, label: label, when: clock(date), until: until))
        }
        // Soonest first, stable: on the same minute the preset listed first keeps it (`sort_by_key` + `dedup`).
        let minute = { (p: LaterPreset) in Int((p.until / 60_000).rounded(.down)) }
        let sorted = rows.enumerated().sorted { (minute($0.element), $0.offset) < (minute($1.element), $1.offset) }.map(\.element)
        var out: [LaterPreset] = []
        for row in sorted where out.last.map({ minute($0) != minute(row) }) ?? true { out.append(row) }
        return out
    }

    // MARK: Search

    /// The rows whose title, project or Computer holds every word of the query.
    public static func search(_ entries: [ChatEntry], query: String) -> [ChatEntry] {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        guard !words.isEmpty else { return entries }
        return entries.filter { entry in
            let haystack = "\(entry.conversation.title) \(entry.conversation.projectName) \(entry.computerName) \(entry.conversation.model)".lowercased()
            return words.allSatisfy { haystack.contains($0) }
        }.sorted(by: newestFirst)
    }
}
