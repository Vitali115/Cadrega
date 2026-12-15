import CoreGraphics
import Foundation

/// One active chat slot in Panoramica's vertical TikTok-style deck.
/// Matches Desktop's `moveset/activity.ts` rule: active chats ONLY (`Richiede input`,
/// `In corso`, `Completate`, and Bots while they work or ask for input — never cold chats).
public struct PanoramicaEntry: Identifiable, Hashable, Sendable {
    public enum Bucket: String, Hashable, Sendable {
        case attention
        case running
        case done

        public var label: String {
            switch self {
            case .attention: "Richiede input"
            case .running: "In corso"
            case .done: "Completate"
            }
        }

        public var isWorking: Bool { self == .attention || self == .running }
    }

    public var id: String { entry.id }
    public var entry: ChatEntry
    public var bucket: Bucket

    public init(entry: ChatEntry, bucket: Bucket) {
        self.entry = entry
        self.bucket = bucket
    }
}

/// One vertical page of Panoramica: either an active chat or an ephemeral "Nuova chat"
/// space created from the top-right `+` button (which holds only the chat composer until sent).
public enum PanoramicaSlot: Identifiable, Hashable, Sendable {
    case chat(PanoramicaEntry)
    case newChat(UUID)

    public var id: String {
        switch self {
        case .chat(let item): item.id
        case .newChat(let token): "new:\(token.uuidString)"
        }
    }

    public var chatEntry: PanoramicaEntry? {
        if case .chat(let item) = self { return item }
        return nil
    }
}

/// Pure ordering for Panoramica's vertical swipe deck (Desktop `docs/moveset.md` parity):
/// 1. `Richiede input` (waiting for approval/question, including active Bots)
/// 2. `In corso` (running chats, chats whose Orchestra children work, and Bots while working)
/// 3. `Completate` (unseen finished chats — never cold `inactive` chats, never idle Bots).
///
/// Pass `keeping` with IDs already open in the current Panoramica session so a chat whose
/// turn completes or gets marked read mid-session never disappears out from under the finger.
public enum PanoramicaFeed {
    public static func ordered(_ chats: [ComputerChats], keeping pinnedIDs: Set<String> = []) -> [PanoramicaEntry] {
        let listed = ChatLists.entries(chats)
        var attention: [ChatEntry] = []
        var running: [ChatEntry] = []
        var done: [ChatEntry] = []

        for entry in listed {
            switch entry.status {
            case .attention:
                attention.append(entry)
            case .running:
                running.append(entry)
            case .done:
                done.append(entry)
            case .inactive:
                if pinnedIDs.contains(entry.id) {
                    done.append(entry)
                }
            }
        }

        // Bots are excluded from `ChatLists.entries`, but appear in Panoramica while they work
        // or ask for input (docs/moveset.md). Idle/completed Bots are never spaces.
        for computer in chats {
            let archived = Set(computer.sidebar.archived)
            let pinned = Set(computer.sidebar.pinned)
            var asked: [String: Approval] = [:]
            for approval in computer.approvals where asked[approval.conversationID] == nil {
                asked[approval.conversationID] = approval
            }
            let attentionIDs = Set(asked.keys)
            let children = OrchestraTree.children(computer.conversations)
            let marks = children.isEmpty ? [:] : OrchestraTree.indicators(computer.conversations)
            let asking = OrchestraTree.asking(computer.conversations)

            for c in computer.conversations where c.isBotLike && c.botDeletedAt == nil && !c.isHiddenStarted && !archived.contains(c.id) {
                let botStatus = BotLists.status(c, pulse: computer.pulses[c.id], waiting: attentionIDs.contains(c.id))
                let st: ChatStatus = {
                    switch botStatus {
                    case .attention: return .attention
                    case .running: return .running
                    case .ready: return ChatLists.status(c, attention: attentionIDs)
                    }
                }()
                let entryID = "\(computer.computerID)/\(c.id)"
                let keepWhileOpen = pinnedIDs.contains(entryID)
                guard st == .attention || st == .running || keepWhileOpen else { continue }
                let entry = ChatEntry(
                    computerID: computer.computerID,
                    computerName: computer.computerName,
                    conversation: c,
                    status: st,
                    pinned: pinned.contains(c.id),
                    later: computer.sidebar.laterEntry(c.id),
                    askedSince: asked[c.id]?.createdAt,
                    asksPermission: asked[c.id]?.isPermission ?? false,
                    pullRequest: PullRequests.current(computer.pullRequests[c.id])?.pullRequest,
                    pullRequests: computer.pullRequests[c.id]?.count ?? 0,
                    orchestra: marks[c.id],
                    started: marks[c.id] == nil ? [] : OrchestraTree.started(under: c.id, children: children, asking: asking)
                )
                switch st {
                case .attention: attention.append(entry)
                case .running: running.append(entry)
                case .done, .inactive: done.append(entry)
                }
            }
        }

        let byActivity: (ChatEntry, ChatEntry) -> Bool = { a, b in
            let ta = ChatLists.activityAt(a)
            let tb = ChatLists.activityAt(b)
            if ta != tb { return ta > tb }
            return a.id < b.id
        }
        attention.sort(by: byActivity)
        running.sort(by: byActivity)
        done.sort(by: byActivity)

        var out: [PanoramicaEntry] = []
        out.append(contentsOf: attention.map { PanoramicaEntry(entry: $0, bucket: .attention) })
        out.append(contentsOf: running.map { PanoramicaEntry(entry: $0, bucket: .running) })
        out.append(contentsOf: done.map { PanoramicaEntry(entry: $0, bucket: .done) })
        return out
    }
}

/// One full-screen horizontal card inside an active chat in Panoramica:
/// - Card 0: `.chat` — the real 1:1 `ConversationScreen`
/// - Card 1: `.summary` — the real 1:1 `ActivitySummaryView` (`Riepilogo`)
/// - Card 2 (when the chat has agents/orchestra/processes): `.agents` — native Agenti overview
///   where any Orchestra chat or subagent (live or finished) can be opened individually
/// - Cards 3+: ONLY currently working Orchestra child chats, live subagents, and open browser
///   screens, so swiping right lands directly on live work without needing to tap first.
public enum PanoramicaCard: Identifiable, Hashable, Sendable {
    case chat
    case summary
    case agents
    case liveOrchestra(ChatPresence)
    case liveSubagent(ExecutionSummary)
    case liveBrowser(PipCardEntry)

    public var id: String {
        switch self {
        case .chat: "chat"
        case .summary: "summary"
        case .agents: "agents"
        case .liveOrchestra(let c): "orchestra:\(c.id)"
        case .liveSubagent(let e): "subagent:\(e.id)"
        case .liveBrowser(let b): "browser:\(b.pageId)"
        }
    }

    public var title: String {
        switch self {
        case .chat: "Chat"
        case .summary: "Riepilogo"
        case .agents: "Agenti"
        case .liveOrchestra(let c): c.role ?? c.displayTitle
        case .liveSubagent(let e): e.displayName
        case .liveBrowser(let b): b.title.isEmpty ? "Browser" : b.title
        }
    }

    public var isLive: Bool {
        switch self {
        case .chat, .summary, .agents: false
        case .liveOrchestra(let c): c.startedState.atWork || c.asks
        case .liveSubagent(let e): e.isLive
        case .liveBrowser(let b): b.loading || b.agentWaiting
        }
    }

    public var needsAttention: Bool {
        switch self {
        case .liveOrchestra(let c): c.asks
        case .liveBrowser(let b): b.agentWaiting
        default: false
        }
    }
}

public enum PanoramicaCards {
    /// Builds the deterministic horizontal card sequence for one active chat.
    public static func build(
        executions: [ExecutionSummary],
        orchestra: OrchestraChats?,
        browserCards: [PipCardEntry]
    ) -> [PanoramicaCard] {
        var cards: [PanoramicaCard] = [.chat, .summary]

        let nodes = OrchestraTree.flatten(OrchestraTree.nodes(executions, read: orchestra?.chats))
        let nonChatExecutions = executions.filter { $0.chat == nil }
        let hasAnyAgents = !nodes.isEmpty || !nonChatExecutions.isEmpty

        if hasAnyAgents {
            cards.append(.agents)
        }

        // Only LIVE / WORKING child chats and subagents get direct swipe-right cards past Agenti;
        // finished ones stay organized inside `.agents` without cluttering the swipe track.
        let liveChats = nodes
            .filter { $0.state.atWork || $0.chat.asks }
            .sorted { a, b in
                if a.chat.asks != b.chat.asks { return a.chat.asks }
                return a.chat.displayTitle.localizedCaseInsensitiveCompare(b.chat.displayTitle) == .orderedAscending
            }
        var seenChats = Set<String>()
        for node in liveChats where seenChats.insert(node.chat.id).inserted {
            cards.append(.liveOrchestra(node.chat))
        }

        let liveSubagents = executions
            .filter { $0.chat == nil && !$0.isProcess && $0.isLive }
            .sorted { ($0.startedAt ?? 0) > ($1.startedAt ?? 0) }
        for agent in liveSubagents {
            cards.append(.liveSubagent(agent))
        }

        for card in browserCards {
            cards.append(.liveBrowser(card))
        }

        return cards
    }
}

extension ChatPresence {
    public var startedState: StartedState {
        if asks { return .approval }
        if detached { return .detached }
        return state.flatMap(StartedState.init(rawValue:)) ?? .idle
    }
}

// MARK: - 120fps App-Switcher Deck Physics & Order Freeze

/// Pure, deterministic spring/paging helpers shared by Panoramica's 2D UIKit App-Switcher deck
/// and verified directly in unit tests.
public enum PanoramicaPhysics {
    /// Smooth asymptotic rubber-band resistance at deck edges: `L * d / (L + |d|)`.
    public static func rubberBand(_ delta: Double, limit: Double = 64) -> Double {
        guard limit > 0 else { return 0 }
        return limit * delta / (limit + abs(delta))
    }

    /// Decides whether a released drag advances (-1 or +1) or cancels back to center (0).
    /// Positive `offset` / `velocity` means the user dragged right/down (revealing the previous index `-1`);
    /// negative `offset` / `velocity` means the user dragged left/up (revealing the next index `+1`).
    /// Never jumps more than ±1 slot per flick; cancelled half-swipes always return `0`.
    public static func pageStep(
        offset: Double,
        velocity: Double,
        pageSpan: Double,
        currentIndex: Int,
        count: Int,
        thresholdRatio: Double = 0.28,
        projectionSeconds: Double = 0.14
    ) -> Int {
        guard count > 1, pageSpan > 1 else { return 0 }
        let projected = offset + velocity * projectionSeconds
        let threshold = pageSpan * thresholdRatio
        let rawStep: Int
        if projected <= -threshold {
            rawStep = 1
        } else if projected >= threshold {
            rawStep = -1
        } else {
            rawStep = 0
        }
        let target = currentIndex + rawStep
        guard target >= 0 && target < count else { return 0 }
        return rawStep
    }
}

/// Freezes the vertical slot ordering during an active drag or settle spring so background
/// WebSocket updates can never shift indices out from under the user's finger.
public struct PanoramicaDeckIndex: Equatable, Sendable {
    public private(set) var ids: [String] = []
    public private(set) var isFrozen = false
    private var pendingIDs: [String]?

    public init(ids: [String] = []) {
        self.ids = ids
    }

    public mutating func freeze() {
        isFrozen = true
    }

    /// Applies incoming slot IDs immediately when idle, or stashes them until `unfreeze(keeping:)`.
    public mutating func update(_ nextIDs: [String]) {
        if isFrozen {
            pendingIDs = nextIDs
        } else if ids != nextIDs {
            ids = nextIDs
        }
    }

    /// Releases the freeze and reconciles any stashed ordering while returning the best active ID.
    @discardableResult
    public mutating func unfreeze(keeping activeID: String?) -> String? {
        isFrozen = false
        if let pending = pendingIDs {
            pendingIDs = nil
            ids = pending
        }
        if let activeID, ids.contains(activeID) {
            return activeID
        }
        return ids.first
    }
}

// MARK: - Continuous switcher geometry (points and fractional card indices)

private func smoothUnit(_ value: Double) -> Double {
    let t = min(1, max(0, value))
    return t * t * (3 - 2 * t)
}

public enum PanoramicaVerticalLayout {
    public static let focusScale = 0.80
    public static let focusOffsetY = 24.0
    private static let neighborScale = 0.765

    public struct Transform: Equatable, Sendable {
        public let centerY: Double
        public let scale: Double
        public let dimAlpha: Double
        public let opacity: Double
    }

    /// The two scales always sum to the same value between adjacent slots. This keeps
    /// the seam narrow even halfway through a drag, independent of the dock or safe area.
    public static func span(stageSize: CGSize) -> Double {
        let height = max(0, stageSize.height)
        return max(1, height * (focusScale + neighborScale) / 2 + min(12, height * 0.018))
    }

    public static func transform(deltaY: Double, stageSize: CGSize) -> Transform {
        let distance = abs(deltaY)
        let depth = smoothUnit(distance)
        return Transform(
            centerY: stageSize.height / 2 + focusOffsetY + deltaY * span(stageSize: stageSize),
            scale: focusScale + (neighborScale - focusScale) * depth,
            dimAlpha: 0.18 * depth,
            opacity: 1 - smoothUnit((distance - 1.15) / 0.45)
        )
    }
}

public enum PanoramicaShingleLayout {
    public struct CardTransform: Equatable, Sendable {
        public let offsetX: Double
        public let offsetY: Double
        public let scale: Double
        public let dimAlpha: Double
        public let opacity: Double
        public let zIndex: Double
        public let headerOpacity: Double
    }

    /// The full-size content always uses stage bounds. cardSize is its visible footprint at rest.
    public static func span(cardSize: CGSize) -> Double {
        // Overlap only the outer card gutter at rest so trailing text remains legible.
        max(1, cardSize.width * 0.97)
    }

    public static func transform(delta: Double, stageSize: CGSize, cardSize: CGSize) -> CardTransform {
        let focus = PanoramicaVerticalLayout.focusScale
        let behind = max(0, -delta)
        let depth = pow(0.935, behind)
        let right = max(0, delta)
        // Compensate for the receding card's narrower half-width, then distribute the
        // remaining gutter asymptotically. Even the third edge stays inside the display.
        let gutter = max(0, (stageSize.width - cardSize.width) / 2)
        let tucked = (1 - depth) * cardSize.width / 2 + gutter * (1 - exp(-0.77 * behind))
        return CardTransform(
            offsetX: right * span(cardSize: cardSize) - tucked,
            offsetY: 0,
            scale: focus * depth * (1 - 0.012 * smoothUnit(right)),
            dimAlpha: 0.34 * (1 - exp(-0.65 * behind)),
            opacity: (1 - smoothUnit(behind - 3)) * (1 - smoothUnit((right - 1.25) / 0.45)),
            zIndex: delta,
            headerOpacity: 1 - smoothUnit(abs(delta) / 0.66)
        )
    }

    /// Finger velocity is in points/second, with a leftward flick advancing the index.
    /// Sum the remaining per-millisecond displacement at the normal scroll deceleration rate.
    public static func targetIndex(current: Double, velocityX: Double, cardSpan: Double, count: Int) -> Int {
        guard count > 1, current.isFinite else { return 0 }
        let rate = 0.998
        let projected = cardSpan > 0 && velocityX.isFinite
            ? current - velocityX * rate / (1_000 * (1 - rate) * cardSpan)
            : current
        return Int(min(Double(count - 1), max(0, projected.rounded())))
    }
}

/// Projection shared by the root surface and the deck. Both interactive lifts and
/// button-driven springs land on exactly the same geometry as the focused shell.
public struct PanoramicaLiftCurve: Equatable, Sendable {
    public static let cornerRadiusAtRest = 38.0
    public let progress: Double
    public let scale: Double
    public let cornerRadius: Double
    public let offsetX: Double
    public let offsetY: Double
    public let backdropOpacity: Double
    public let neighborsReveal: Double
    public let dockHideProgress: Double

    public init(translation: CGSize, containerSize: CGSize) {
        let travel = min(220, max(140, containerSize.height * 0.23))
        self.init(progress: -translation.height / travel, translation: translation)
    }

    public init(progress: Double, translation: CGSize = .zero) {
        let p = min(1, max(0, progress))
        let tracking = (1 - p) * smoothUnit(p / 0.12)
        self.progress = p
        scale = 1 - (1 - PanoramicaVerticalLayout.focusScale) * p
        cornerRadius = Self.cornerRadiusAtRest * p
        offsetX = PanoramicaPhysics.rubberBand(translation.width, limit: 90) * tracking
        offsetY = PanoramicaVerticalLayout.focusOffsetY * smoothUnit(p)
            + PanoramicaPhysics.rubberBand(min(0, translation.height), limit: 180) * tracking
        backdropOpacity = smoothUnit(p / 0.85)
        neighborsReveal = smoothUnit((p - 0.12) / 0.88)
        dockHideProgress = smoothUnit(p / 0.68)
    }

    public static func shouldCommitLift(translationY: Double, velocityY: Double, containerHeight: Double) -> Bool {
        let threshold = min(84, max(56, containerHeight * 0.10))
        return translationY <= -threshold || (translationY < -18 && velocityY <= -420)
    }
}
