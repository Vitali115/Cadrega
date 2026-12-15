import Foundation

/// Categories of context window usage (`packages/contracts/src/context.ts` `contextCategories`).
public enum ContextCategory: String, CaseIterable, Codable, Hashable, Sendable, Identifiable {
    case systemPrompt
    case toolDefinitions
    case rules
    case skills
    case mcp
    case subagents
    case conversation

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .systemPrompt: "Prompt di sistema"
        case .toolDefinitions: "Definizioni tool"
        case .rules: "Regole"
        case .skills: "Skill"
        case .mcp: "MCP e tool dinamici"
        case .subagents: "Definizioni subagenti"
        case .conversation: "Conversazione"
        }
    }

    /// Exact Desktop swatch hex (`packages/contracts/src/context.ts`).
    public var hex: UInt32 {
        switch self {
        case .systemPrompt: 0x999999
        case .toolDefinitions: 0x9583ED
        case .rules: 0x39A269
        case .skills: 0xF2B763
        case .mcp: 0xAD8BA6
        case .subagents: 0x78ACE4
        case .conversation: 0xD77B74
        }
    }
}

public enum ContextLevel: Equatable, Sendable {
    case normal
    case high
    case full
}

public enum ContextDisplayReason: String, Equatable, Sendable {
    case reported
    case unreported
    case compacted
    case modelChanged = "model-changed"
}

public struct EventContextRef: Codable, Hashable, Sendable {
    public var turnId: String
    public var runId: String
    public var sessionBindingId: String?
    public var sessionGeneration: Int?

    public init(turnId: String, runId: String, sessionBindingId: String? = nil, sessionGeneration: Int? = nil) {
        self.turnId = turnId
        self.runId = runId
        self.sessionBindingId = sessionBindingId
        self.sessionGeneration = sessionGeneration
    }

    enum CodingKeys: String, CodingKey { case turnId, runId, sessionBindingId, sessionGeneration }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        turnId = c.lenient(String.self, .turnId) ?? ""
        runId = c.lenient(String.self, .runId) ?? ""
        sessionBindingId = c.lenient(String.self, .sessionBindingId)
        sessionGeneration = c.number(.sessionGeneration).map { Int($0) }
    }
}

public struct ContextSession: Codable, Hashable, Sendable {
    public var bindingId: String
    public var conversationId: String
    public var provider: ProviderID
    public var providerInstanceId: String
    public var workspace: String
    public var generation: Int
    public var nativeId: String
    public var model: String?

    public init(
        bindingId: String,
        conversationId: String = "",
        provider: ProviderID,
        providerInstanceId: String = "",
        workspace: String = "",
        generation: Int = 1,
        nativeId: String = "",
        model: String? = nil
    ) {
        self.bindingId = bindingId
        self.conversationId = conversationId
        self.provider = provider
        self.providerInstanceId = providerInstanceId.isEmpty ? provider.defaultInstance : providerInstanceId
        self.workspace = workspace
        self.generation = generation
        self.nativeId = nativeId
        self.model = model
    }

    enum CodingKeys: String, CodingKey { case bindingId, conversationId, provider, providerInstanceId, workspace, generation, nativeId, model }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        bindingId = try c.decode(String.self, forKey: .bindingId)
        conversationId = c.lenient(String.self, .conversationId) ?? ""
        provider = c.lenient(ProviderID.self, .provider) ?? .claude
        providerInstanceId = c.lenient(String.self, .providerInstanceId) ?? provider.defaultInstance
        workspace = c.lenient(String.self, .workspace) ?? ""
        generation = Int(c.number(.generation) ?? 0)
        nativeId = c.lenient(String.self, .nativeId) ?? ""
        model = c.lenient(String.self, .model)
    }
}

public struct ContextObservation: Codable, Hashable, Sendable {
    public var status: String
    public var source: String
    public var method: String
    public var measuredAt: Double
    public var model: String?
    public var nativeSessionId: String
    public var nativeTurnId: String?
    public var used: Double?
    public var capacity: Double?
    public var effectiveLimit: Double?
    public var autoCompactThreshold: Double?
    public var autoCompactEnabled: Bool?
    public var categories: [String: Double]

    public init(
        status: String = "observed",
        source: String = "provider",
        method: String = "claude-context-usage",
        measuredAt: Double = 0,
        model: String? = nil,
        nativeSessionId: String = "",
        nativeTurnId: String? = nil,
        used: Double? = nil,
        capacity: Double? = nil,
        effectiveLimit: Double? = nil,
        autoCompactThreshold: Double? = nil,
        autoCompactEnabled: Bool? = nil,
        categories: [String: Double] = [:]
    ) {
        self.status = status
        self.source = source
        self.method = method
        self.measuredAt = measuredAt
        self.model = model
        self.nativeSessionId = nativeSessionId
        self.nativeTurnId = nativeTurnId
        self.used = used
        self.capacity = capacity
        self.effectiveLimit = effectiveLimit
        self.autoCompactThreshold = autoCompactThreshold
        self.autoCompactEnabled = autoCompactEnabled
        self.categories = categories
    }

    enum CodingKeys: String, CodingKey {
        case status, source, method, measuredAt, model, nativeSessionId, nativeTurnId
        case used, capacity, effectiveLimit, autoCompactThreshold, autoCompactEnabled, categories
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = c.lenient(String.self, .status) ?? "observed"
        source = c.lenient(String.self, .source) ?? "unknown"
        method = c.lenient(String.self, .method) ?? ""
        measuredAt = c.number(.measuredAt) ?? 0
        model = c.lenient(String.self, .model)
        nativeSessionId = c.lenient(String.self, .nativeSessionId) ?? ""
        nativeTurnId = c.lenient(String.self, .nativeTurnId)
        used = c.number(.used)
        capacity = c.number(.capacity)
        effectiveLimit = c.number(.effectiveLimit)
        autoCompactThreshold = c.number(.autoCompactThreshold)
        autoCompactEnabled = c.lenient(Bool.self, .autoCompactEnabled)
        var parsed: [String: Double] = [:]
        if let raw = c.lenient(JSONValue.self, .categories)?.object {
            for (k, v) in raw {
                if let n = v.number, n.isFinite, n >= 0 { parsed[k] = n }
            }
        }
        categories = parsed
    }
}

public struct ContextSnapshot: Codable, Hashable, Sendable {
    public var status: String
    public var source: String
    public var method: String
    public var measuredAt: Double
    public var model: String?
    public var nativeSessionId: String
    public var nativeTurnId: String?
    public var used: Double?
    public var capacity: Double?
    public var effectiveLimit: Double?
    public var autoCompactThreshold: Double?
    public var autoCompactEnabled: Bool?
    public var categories: [String: Double]
    public var selectedModel: String
    public var turnId: String
    public var runId: String
    public var sessionBindingId: String
    public var sessionGeneration: Int
    public var seq: Double

    public init(
        observation: ContextObservation,
        selectedModel: String,
        turnId: String,
        runId: String,
        sessionBindingId: String,
        sessionGeneration: Int,
        seq: Double
    ) {
        status = observation.status
        source = observation.source
        method = observation.method
        measuredAt = observation.measuredAt
        model = observation.model
        nativeSessionId = observation.nativeSessionId
        nativeTurnId = observation.nativeTurnId
        used = observation.used
        capacity = observation.capacity
        effectiveLimit = observation.effectiveLimit
        autoCompactThreshold = observation.autoCompactThreshold
        autoCompactEnabled = observation.autoCompactEnabled
        categories = observation.categories
        self.selectedModel = selectedModel
        self.turnId = turnId
        self.runId = runId
        self.sessionBindingId = sessionBindingId
        self.sessionGeneration = sessionGeneration
        self.seq = seq
    }

    enum CodingKeys: String, CodingKey {
        case status, source, method, measuredAt, model, nativeSessionId, nativeTurnId
        case used, capacity, effectiveLimit, autoCompactThreshold, autoCompactEnabled, categories
        case selectedModel, turnId, runId, sessionBindingId, sessionGeneration, seq
    }

    public init(from decoder: Decoder) throws {
        let obs = try ContextObservation(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            observation: obs,
            selectedModel: c.lenient(String.self, .selectedModel) ?? "",
            turnId: c.lenient(String.self, .turnId) ?? "",
            runId: c.lenient(String.self, .runId) ?? "",
            sessionBindingId: c.lenient(String.self, .sessionBindingId) ?? "",
            sessionGeneration: Int(c.number(.sessionGeneration) ?? 0),
            seq: c.number(.seq) ?? 0
        )
    }

    public func tokens(for category: ContextCategory) -> Double? {
        categories[category.rawValue]
    }
}

public struct ContextSessionEntry: Codable, Hashable, Sendable {
    public var session: ContextSession
    public var snapshot: ContextSnapshot?

    public init(session: ContextSession, snapshot: ContextSnapshot?) {
        self.session = session
        self.snapshot = snapshot
    }

    enum CodingKeys: String, CodingKey { case session, snapshot }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        session = try c.decode(ContextSession.self, forKey: .session)
        snapshot = c.lenient(ContextSnapshot.self, .snapshot)
    }
}

/// Conversation-level context usage state returned by `timeline.page` and reduced from live events.
public struct ContextView: Decodable, Hashable, Sendable {
    public static let empty = ContextView(sessions: [], activeTurn: nil, seq: 0)

    public var sessions: [ContextSessionEntry]
    public var activeTurn: Turn?
    public var seq: Double

    public init(sessions: [ContextSessionEntry] = [], activeTurn: Turn? = nil, seq: Double = 0) {
        self.sessions = sessions
        self.activeTurn = activeTurn
        self.seq = seq
    }

    enum CodingKeys: String, CodingKey { case sessions, activeTurn, seq }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessions = c.lossy(ContextSessionEntry.self, .sessions)
        activeTurn = c.lenient(Turn.self, .activeTurn)
        seq = c.number(.seq) ?? 0
    }

    /// Exact port of `reduceContext` in `packages/client/src/context.ts`.
    public func applying(_ saved: SavedEvent) -> ContextView {
        guard saved.seq > seq else { return self }
        var nextSessions = sessions
        var nextTurn = activeTurn
        switch saved.event {
        case .turnStarted(_, let turn):
            nextTurn = turn
        case .turnPhase(_, let turnID, let phase):
            if nextTurn?.id == turnID { nextTurn?.phase = phase }
        case .turnCompleted(_, let turnID, _, _, _):
            if nextTurn?.id == turnID { nextTurn = nil }
        case .sessionBound(_, let session, let ctx):
            let old = nextSessions.first { $0.session.bindingId == session.bindingId }
            nextSessions = [ContextSessionEntry(session: session, snapshot: old?.snapshot)]
                + nextSessions.filter {
                    $0.session.providerInstanceId != session.providerInstanceId || $0.session.workspace != session.workspace
                }
            if nextSessions.count > 32 { nextSessions = Array(nextSessions.prefix(32)) }
            if let turn = nextTurn, turn.id == ctx?.turnId {
                nextTurn?.sessionBindingId = session.bindingId
                nextTurn?.sessionGeneration = session.generation
                nextTurn?.effectiveModel = session.model
            }
        case .contextUpdated(_, let observation, let ctx):
            guard let ctx, let bindingID = ctx.sessionBindingId, let gen = ctx.sessionGeneration else { return self }
            let selected = nextTurn?.selection?.model ?? ""
            nextSessions = nextSessions.map { row in
                guard row.session.bindingId == bindingID && row.session.generation == gen else { return row }
                var copy = row
                copy.snapshot = ContextSnapshot(
                    observation: observation,
                    selectedModel: selected,
                    turnId: ctx.turnId,
                    runId: ctx.runId,
                    sessionBindingId: bindingID,
                    sessionGeneration: gen,
                    seq: saved.seq
                )
                return copy
            }
        default:
            return self
        }
        return ContextView(sessions: nextSessions, activeTurn: nextTurn, seq: saved.seq)
    }
}

/// Resolved context usage ready for the composer ring and detail popover (`packages/client/src/context.ts` `selectContext`).
public struct ContextDisplay: Equatable, Sendable {
    public var snapshot: ContextSnapshot?
    public var previous: ContextSnapshot?
    public var provider: ProviderID
    public var activeTurn: Turn?
    public var reason: ContextDisplayReason
    public var historical: Bool

    public static func select(
        view: ContextView,
        conversation: Conversation,
        selection: ModelSelection
    ) -> ContextDisplay {
        let active: Turn? = (view.activeTurn != nil && view.activeTurn?.runId == conversation.runID) ? view.activeTurn : nil
        let target = active?.selection ?? selection
        let instanceID = target.providerInstanceID ?? conversation.providerInstanceID ?? target.provider.defaultInstance

        let row: ContextSessionEntry?
        if let bindingID = active?.sessionBindingId, let gen = active?.sessionGeneration {
            row = view.sessions.first { $0.session.bindingId == bindingID && $0.session.generation == gen }
        } else {
            row = view.sessions.first {
                $0.session.provider == target.provider
                    && $0.session.workspace == conversation.cwd
                    && $0.session.providerInstanceId == instanceID
            } ?? view.sessions.first {
                $0.session.provider == target.provider && $0.session.workspace == conversation.cwd
            }
        }
        let snapshot = row?.snapshot

        func modelKey(_ model: String) -> String {
            target.provider == .claude && model == "default" ? "" : model
        }
        let modelConfirmed: Bool
        if let snapshot {
            if let active, snapshot.turnId == active.id {
                modelConfirmed = true
            } else if let effective = active?.effectiveModel {
                modelConfirmed = snapshot.model == effective
            } else {
                modelConfirmed = (snapshot.model != nil && snapshot.model == target.model)
                    || modelKey(target.model) == modelKey(snapshot.selectedModel)
            }
        } else {
            modelConfirmed = false
        }

        let invalidated = snapshot?.status == "invalidated"
        let usable: ContextSnapshot? = (modelConfirmed && !invalidated) ? snapshot : nil
        let reason: ContextDisplayReason = invalidated
            ? .compacted
            : (snapshot != nil && !modelConfirmed ? .modelChanged : (usable != nil ? .reported : .unreported))
        let historical = usable != nil && (active == nil || usable?.turnId != active?.id)
        return ContextDisplay(
            snapshot: usable,
            previous: snapshot,
            provider: target.provider,
            activeTurn: active,
            reason: reason,
            historical: historical
        )
    }

    public var percent: Int? {
        guard let used = snapshot?.used, let capacity = snapshot?.capacity, capacity > 0 else { return nil }
        return Int((used / capacity * 100).rounded())
    }

    /// Clamped 0...100 fill ratio for the circular ring.
    public var ratio: Double {
        guard let used = snapshot?.used, let capacity = snapshot?.capacity, capacity > 0 else { return 0 }
        return min(100, max(0, (used / capacity) * 100))
    }

    public var level: ContextLevel {
        guard let percent else { return .normal }
        if percent >= 100 { return .full }
        if percent > 70 { return .high }
        return .normal
    }

    public var showsPercentBesideRing: Bool {
        guard let percent else { return false }
        return percent > 70
    }

    public var knownCategoryTotal: Double {
        guard let snapshot else { return 0 }
        return ContextCategory.allCases.reduce(0) { $0 + (snapshot.tokens(for: $1) ?? 0) }
    }

    public var isConsistent: Bool {
        guard let used = snapshot?.used else { return false }
        return knownCategoryTotal <= used
    }

    public var isSegmented: Bool {
        guard let cap = snapshot?.capacity, cap > 0 else { return false }
        return knownCategoryTotal > 0 && isConsistent
    }

    public var unattributedTokens: Double {
        guard let used = snapshot?.used, isConsistent else { return 0 }
        return max(0, used - knownCategoryTotal)
    }

    /// Formats token counts exactly like Desktop `ContextUsage.tsx` (`980`, `12.4K`, `200K`, `1M`).
    public static func formatTokens(_ value: Double?, capacity: Bool = false) -> String {
        guard let value, value.isFinite else { return "—" }
        if value < 1000 { return "\(Int(value.rounded()))" }
        let isMillion = value >= 1_000_000
        let unit: Double = isMillion ? 1_000_000 : 1000
        let scaled = value / unit
        let suffix = isMillion ? "M" : "K"
        if capacity {
            let rounded = (scaled * 10).rounded() / 10
            if rounded.truncatingRemainder(dividingBy: 1) == 0 {
                return "\(Int(rounded))\(suffix)"
            }
            return String(format: "%.1f%@", rounded, suffix)
        }
        return String(format: "%.1f%@", scaled, suffix)
    }
}
