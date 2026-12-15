import Foundation

// A chat's pull requests (packages/contracts/src/pull-requests.ts): the core finds them on GitHub
// and pushes each chat's list; nothing here is part of a conversation's journal. The states, the
// glyph's state and the colours are the desktop's (apps/renderer/src/pull-requests.css).

public struct PullRequest: Decodable, Hashable, Sendable, Identifiable {
    /// Its page, and its identity.
    public var url: String
    public var host: String
    /// "owner/name".
    public var repository: String
    public var number: Int
    public var title: String
    /// GitHub's own: "open", "closed", "merged".
    public var state: String
    public var isDraft: Bool
    public var headBranch: String
    public var baseBranch: String
    public var additions: Int
    public var deletions: Int
    public var changedFiles: Int
    public var author: String?
    public var updatedAt: Double?
    public var mergedAt: Double?
    public var closedAt: Double?
    public var syncedAt: Double
    /// "passing", "pending", "failing"; nil when an open one's checks were not read.
    public var checks: String?
    /// Whether `checks` was sent at all (null counts: the read happened and found none).
    public var checksRead: Bool
    /// "mergeable", "conflicting", "unknown".
    public var mergeable: String?
    public var mergeState: String?

    public var id: String { url }

    enum CodingKeys: String, CodingKey {
        case url, host, repository, number, title, state, isDraft, headBranch, baseBranch, additions, deletions, changedFiles
        case author, updatedAt, mergedAt, closedAt, syncedAt, checks, mergeable, mergeState
    }

    public init(url: String, number: Int, title: String = "", state: String = "open", isDraft: Bool = false, checks: String? = nil, checksRead: Bool = false,
                mergeable: String? = nil, mergeState: String? = nil, updatedAt: Double? = nil, syncedAt: Double = 0, repository: String = "") {
        self.url = url
        host = "github.com"
        self.repository = repository
        self.number = number
        self.title = title
        self.state = state
        self.isDraft = isDraft
        headBranch = ""
        baseBranch = ""
        additions = 0
        deletions = 0
        changedFiles = 0
        self.updatedAt = updatedAt
        self.syncedAt = syncedAt
        self.checks = checks
        self.checksRead = checksRead || checks != nil
        self.mergeable = mergeable
        self.mergeState = mergeState
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        url = try c.decode(String.self, forKey: .url)
        host = c.lenient(String.self, .host) ?? ""
        repository = c.lenient(String.self, .repository) ?? ""
        number = Int(c.number(.number) ?? 0)
        title = c.lenient(String.self, .title) ?? ""
        state = c.lenient(String.self, .state) ?? "open"
        isDraft = c.lenient(Bool.self, .isDraft) ?? false
        headBranch = c.lenient(String.self, .headBranch) ?? ""
        baseBranch = c.lenient(String.self, .baseBranch) ?? ""
        additions = Int(c.number(.additions) ?? 0)
        deletions = Int(c.number(.deletions) ?? 0)
        changedFiles = Int(c.number(.changedFiles) ?? 0)
        author = c.lenient(String.self, .author)
        updatedAt = c.number(.updatedAt)
        mergedAt = c.number(.mergedAt)
        closedAt = c.number(.closedAt)
        syncedAt = c.number(.syncedAt) ?? 0
        checks = c.lenient(String.self, .checks)
        // `checks === undefined` is what leaves an open one plain: a null was read.
        checksRead = c.contains(.checks)
        mergeable = c.lenient(String.self, .mergeable)
        mergeState = c.lenient(String.self, .mergeState)
    }

    /// What the glyphs and labels show: a draft apart from an open one.
    public var status: PullRequestStatus {
        switch state {
        case "merged": .merged
        case "closed": .closed
        case "open": isDraft ? .draft : .open
        // A state this app does not know draws as closed, as the desktop's table does.
        default: .closed
        }
    }

    /// The glyph's state (`pullRequestVisual`): an open one read with its checks is ready or
    /// successful (green dot), in progress (yellow) or failing (red: a failed check or a conflict).
    public var visual: PullRequestVisual {
        let status = status
        guard status == .open, checksRead else { return PullRequestVisual(status) }
        let canMerge = mergeable == "mergeable" && ["CLEAN", "HAS_HOOKS", "UNSTABLE"].contains(mergeState ?? "")
        if mergeable == "conflicting" || checks == "failing" { return .failing }
        if checks == "passing", !canMerge { return .successful }
        return canMerge ? .ready : .inProgress
    }

    /// The desktop's words for the state.
    public var stateLabel: String {
        switch status {
        case .merged: "Unita"
        case .draft: "Bozza"
        case .closed: "Chiuso"
        case .open: "Pronta per la revisione"
        }
    }
}

public enum PullRequestStatus: String, Sendable, Hashable { case open, draft, merged, closed }

public enum PullRequestVisual: String, Sendable, Hashable, CaseIterable {
    case open, draft, merged, closed, ready, successful
    case inProgress = "in_progress"
    case failing

    init(_ status: PullRequestStatus) {
        switch status {
        case .open: self = .open
        case .draft: self = .draft
        case .merged: self = .merged
        case .closed: self = .closed
        }
    }

    /// Which drawing it is: an open one read with its checks is the branch with a dot.
    public var glyph: PullRequestGlyphShape {
        switch self {
        case .open: .open
        case .draft: .draft
        case .merged: .merged
        case .closed: .closed
        case .ready, .successful, .inProgress, .failing: .dot
        }
    }

    /// The glyph's ink in the status tone (sidebar, rows): merged purple, closed red, the rest grey.
    public var tone: PullRequestTone {
        switch self {
        case .merged: .purple
        case .closed: .red
        default: .grey
        }
    }

    /// The checks' dot: green when it can merge or passes, yellow while it waits, red on a failure.
    public var dot: PullRequestTone? {
        switch self {
        case .ready, .successful: .green
        case .inProgress: .yellow
        case .failing: .red
        default: nil
        }
    }
}

public enum PullRequestGlyphShape: String, Sendable, Hashable, CaseIterable { case open, draft, merged, closed, dot }

/// The desktop's pull request colours (Codex's chart tones), dark and light.
public enum PullRequestTone: String, Sendable, Hashable, CaseIterable {
    case grey, purple, red, green, yellow

    /// 0xRRGGBB and its opacity.
    public func color(dark: Bool) -> (hex: UInt32, alpha: Double) {
        switch self {
        case .grey: dark ? (0xFCFCFC, 0.58) : (0x1F1F1F, 0.5)
        case .purple: (dark ? 0xAD7BF9 : 0x924FF7, 1)
        case .red: (dark ? 0xFF6764 : 0xE02E2A, 1)
        case .green: (dark ? 0x40C977 : 0x00A240, 1)
        case .yellow: (dark ? 0xFFD240 : 0xD9A400, 1)
        }
    }
}

/// A pull request on a chat, and how it came to it: "branch", "agent", "manual", "created".
public struct ChatPullRequest: Decodable, Hashable, Sendable, Identifiable {
    public var source: String
    public var branch: String?
    /// Linked, but not read from GitHub yet.
    public var pending: Bool
    public var pullRequest: PullRequest
    public var id: String { pullRequest.url }

    enum CodingKeys: String, CodingKey { case source, branch, pending, pullRequest }
    public init(pullRequest: PullRequest, source: String = "branch", pending: Bool = false) {
        self.pullRequest = pullRequest
        self.source = source
        self.pending = pending
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        source = c.lenient(String.self, .source) ?? "branch"
        branch = c.lenient(String.self, .branch)
        pending = c.lenient(Bool.self, .pending) ?? false
        pullRequest = try c.decode(PullRequest.self, forKey: .pullRequest)
    }
}

/// Every chat that has pull requests, each with its list.
public typealias PullRequestMap = [String: [ChatPullRequest]]

public enum PullRequests {
    /// A map as the core sends it: a chat whose list does not read is left out, a pull request that
    /// does not read is dropped from its list.
    public static func map(_ raw: JSONValue?) -> PullRequestMap {
        var out: PullRequestMap = [:]
        for (chat, list) in raw?.object ?? [:] {
            out[chat] = (list.array ?? []).compactMap { try? $0.decode(ChatPullRequest.self) }
        }
        return out
    }

    /// A push applied to what is held: the chats named change, an empty list takes the chat away.
    public static func merge(_ held: PullRequestMap, _ pushed: PullRequestMap) -> PullRequestMap {
        var out = held
        for (chat, list) in pushed { out[chat] = list.isEmpty ? nil : list }
        return out
    }

    /// The one a chat shows when it has room for one (`currentPullRequest`): the open one ready for
    /// review updated last, else any open one, else the one updated last.
    public static func current(_ list: [ChatPullRequest]?) -> ChatPullRequest? {
        guard let list, !list.isEmpty else { return nil }
        let updated = { (c: ChatPullRequest) in c.pullRequest.updatedAt ?? c.pullRequest.syncedAt }
        // Stable, newest first, as `toSorted` keeps equal ones in their order.
        let sorted = list.enumerated().sorted { a, b in
            updated(a.element) != updated(b.element) ? updated(a.element) > updated(b.element) : a.offset < b.offset
        }.map(\.element)
        return sorted.first { $0.pullRequest.state == "open" && !$0.pullRequest.isDraft }
            ?? sorted.first { $0.pullRequest.state == "open" }
            ?? sorted.first
    }
}
