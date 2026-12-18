import Foundation

// Chats, approvals and what `bootstrap` answers, as packages/contracts/src/index.ts writes them and
// crates/core-client/src/types.rs reads them: every field the TypeScript marks optional is optional
// here, unknown fields are ignored, and values that grow with the product (providers, run states)
// keep a value this app does not know instead of failing the whole answer.

/// A provider, kept as the core names it ("codex", "claude", "grok", "meta", "antigravity", "opencode", "mistral", "demo").
public struct ProviderID: RawRepresentable, Codable, Hashable, Sendable, Comparable, CustomStringConvertible {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ raw: String) { rawValue = raw }
    public init(from decoder: Decoder) throws { rawValue = try decoder.singleValueContainer().decode(String.self) }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }

    public static let codex = ProviderID("codex")
    public static let claude = ProviderID("claude")
    public static let grok = ProviderID("grok")
    public static let meta = ProviderID("meta")
    public static let antigravity = ProviderID("antigravity")
    public static let opencode = ProviderID("opencode")
    /// Mistral Vibe (`vibe-acp`).
    public static let mistral = ProviderID("mistral")
    public static let demo = ProviderID("demo")
    /// The sidebar's order (crates/sidebar view.rs `PROVIDER_LABELS`).
    public static let known: [ProviderID] = [.codex, .claude, .grok, .meta, .antigravity, .opencode, .mistral, .demo]

    public var label: String {
        switch self {
        case .codex: "Codex"
        case .claude: "Claude"
        case .grok: "Grok"
        case .meta: "Meta Code"
        case .antigravity: "Antigravity"
        case .opencode: "OpenCode"
        case .mistral: "Mistral Vibe"
        case .demo: "Diagnostic stream"
        default: rawValue.capitalized
        }
    }

    /// The instance id of the provider's default account (`instanceId` in contracts/accounts.ts).
    public var defaultInstance: String { "\(rawValue):default" }
    public var description: String { rawValue }
    public static func < (a: ProviderID, b: ProviderID) -> Bool {
        let rank = { (p: ProviderID) in known.firstIndex(of: p) ?? known.count }
        return (rank(a), a.rawValue) < (rank(b), b.rawValue)
    }
}

/// A chat's run state. `approval`: waiting for the person's answer to an approval or a question.
public struct RunState: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(from decoder: Decoder) throws { rawValue = (try? decoder.singleValueContainer().decode(String.self)) ?? "unknown" }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
    public static let idle = RunState(rawValue: "idle")
    public static let running = RunState(rawValue: "running")
    public static let approval = RunState(rawValue: "approval")
    public static let cancelling = RunState(rawValue: "cancelling")
    public static let completed = RunState(rawValue: "completed")
    public static let interrupted = RunState(rawValue: "interrupted")
    public static let failed = RunState(rawValue: "failed")
    /// A turn is under way: the spinner.
    public var isWorking: Bool { self == .running || self == .approval || self == .cancelling }
}

public struct BotProfile: Decodable, Hashable, Sendable {
    public var name: String
    public var label: String
    public var description: String
    public var shape: String
    public var color: String
    public var photo: String
    /// "final": only the answer of each turn; anything else: every message, each when whole.
    public var display: String?
    public var voice: BotVoiceSettings?
    enum CodingKeys: String, CodingKey { case name, label, description, shape, color, photo, display, voice }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = c.lenient(String.self, .name) ?? ""
        label = c.lenient(String.self, .label) ?? ""
        description = c.lenient(String.self, .description) ?? ""
        shape = c.lenient(String.self, .shape) ?? ""
        color = c.lenient(String.self, .color) ?? ""
        photo = c.lenient(String.self, .photo) ?? ""
        display = c.lenient(String.self, .display)
        voice = c.lenient(BotVoiceSettings.self, .voice)
    }
}

public struct BotPreview: Decodable, Hashable, Sendable {
    public var text: String
    public var at: Double
    public var author: String?
}

public struct OrchestraAsk: Decodable, Hashable, Sendable {
    public var chat: String
    public var at: Double
    public var kind: String
    public var question: String?
    enum CodingKeys: String, CodingKey { case chat, at, kind, question }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        chat = try c.decode(String.self, forKey: .chat)
        at = c.number(.at) ?? 0
        kind = c.lenient(String.self, .kind) ?? ""
        question = c.lenient(String.self, .question)
    }
}

/// A chat, as the lists and the timeline need it. Times are JavaScript's: milliseconds since the
/// epoch. Read with its «letta» pair as wire 4 says it (types.rs `with_read_pair`).
public struct Conversation: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var cwd: String
    public var provider: ProviderID
    public var providerInstanceID: String?
    public var model: String
    public var effort: String?
    public var fast: Bool
    public var state: RunState
    public var runID: String?
    public var silent: Bool
    public var updatedAt: Double
    public var createdAt: Double?
    public var projectless: Bool
    public var readAt: Double?
    public var turnEndedAt: Double?
    public var turnStartedAt: Double?
    public var outcome: UInt64
    public var seen: UInt64
    public var backgroundTurnID: String?
    public var bot: BotProfile?
    public var botDeletedAt: Double?
    /// Absent on older Macs (revision zero). An invalid revision is unusable for a profile edit.
    public var botRevision: UInt64?
    /// The transient voice phase ("starting", "active", "stopping").
    public var voice: String?
    public var linkedVoiceChatId: String?
    public var voiceLinkOf: String?
    public var groupMembers: [String]
    public var isGroup: Bool
    public var preview: BotPreview?
    public var canSteer: Bool?
    public var runningPermissionMode: String?
    /// Per provider: "ask", "auto", "acceptEdits", "fullAccess".
    public var permissions: [String: String]
    public var forkOf: String?
    public var forkRoot: String?
    /// Started by another chat's agent: its starter, its place in the tree, how its turns end.
    public var orchestra: OrchestraLink?
    /// Started by another chat's agent: nil when not; `shown` says whether it is a row of its own.
    public var orchestraShown: Bool?
    public var orchestraAtWork: Bool
    /// On the first chat of a tree: a start was refused because the tree is full, or its budget is used.
    public var orchestraFull: Bool
    public var orchestraOver: Bool
    public var orchestraAsks: [OrchestraAsk]
    public var resumeTurnID: String?
    public var plan: TurnPlan?

    enum CodingKeys: String, CodingKey {
        case id, title, cwd, provider, providerInstanceId, model, effort, fast, state, runId, silent, updatedAt, createdAt, projectless
        case readAt, turnEndedAt, turnStartedAt, outcome, seen, backgroundTurnId, bot, botDeletedAt, group, preview, canSteer
        case botRevision, voice, linkedVoiceChatId, voiceLinkOf
        case runningPermissionMode, permissions, forkOf, forkRoot, orchestra, orchestraAsks, orchestraFull, orchestraOver, resume, plan
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = c.lenient(String.self, .title) ?? ""
        cwd = c.lenient(String.self, .cwd) ?? ""
        provider = try c.decode(ProviderID.self, forKey: .provider)
        providerInstanceID = c.lenient(String.self, .providerInstanceId)
        model = c.lenient(String.self, .model) ?? ""
        effort = c.lenient(String.self, .effort)
        fast = c.lenient(Bool.self, .fast) ?? false
        state = c.lenient(RunState.self, .state) ?? RunState(rawValue: "unknown")
        runID = c.lenient(String.self, .runId).flatMap { $0.isEmpty ? nil : $0 }
        silent = c.lenient(Bool.self, .silent) ?? false
        guard let updated = c.number(.updatedAt) else {
            throw DecodingError.dataCorruptedError(forKey: .updatedAt, in: c, debugDescription: "updatedAt is not a number")
        }
        updatedAt = updated
        createdAt = c.number(.createdAt)
        projectless = c.lenient(Bool.self, .projectless) ?? false
        readAt = c.number(.readAt)
        turnEndedAt = c.number(.turnEndedAt)
        turnStartedAt = c.number(.turnStartedAt)
        backgroundTurnID = c.lenient(String.self, .backgroundTurnId)
        bot = c.lenient(BotProfile.self, .bot)
        botDeletedAt = c.number(.botDeletedAt)
        voice = c.lenient(String.self, .voice)
        linkedVoiceChatId = c.lenient(String.self, .linkedVoiceChatId)
        voiceLinkOf = c.lenient(String.self, .voiceLinkOf)
        let group = c.lenient(JSONValue.self, .group)
        groupMembers = group?["members"]?.array?.compactMap(\.string) ?? []
        isGroup = group.map { !$0.isNull } ?? false
        preview = c.lenient(BotPreview.self, .preview)
        canSteer = c.lenient(Bool.self, .canSteer)
        runningPermissionMode = c.lenient(String.self, .runningPermissionMode)
        permissions = c.lenient([String: String].self, .permissions) ?? [:]
        forkOf = c.lenient(String.self, .forkOf)
        forkRoot = c.lenient(String.self, .forkRoot)
        orchestra = OrchestraLink(c.lenient(JSONValue.self, .orchestra))
        orchestraShown = orchestra?.shown
        orchestraAtWork = orchestra?.atWork ?? false
        orchestraFull = c.lenient(JSONValue.self, .orchestraFull).map { !$0.isNull } ?? false
        orchestraOver = c.lenient(JSONValue.self, .orchestraOver).map { !$0.isNull } ?? false
        orchestraAsks = c.lossy(OrchestraAsk.self, .orchestraAsks)
        resumeTurnID = c.lenient(JSONValue.self, .resume)?["turnId"]?.string
        plan = c.lenient(TurnPlan.self, .plan)
        // Wire 4's pair, or the one-time migration of a record without one (continuity.ts `readStateOf`).
        let count = { (key: CodingKeys) -> UInt64? in
            guard let n = c.number(key), n >= 0, n <= 9_007_199_254_740_991, n.rounded() == n else { return nil }
            return UInt64(n)
        }
        botRevision = c.contains(.botRevision) ? count(.botRevision) : 0
        if let outcome = count(.outcome) {
            self.outcome = outcome
            seen = min(count(.seen) ?? 0, outcome)
        } else {
            let said = preview?.at
            let last = bot != nil ? (said ?? 0) : max(turnEndedAt ?? 0, said ?? 0)
            if last > 0 {
                outcome = 1
                seen = (readAt.map { last > $0 } ?? true) ? 0 : 1
            } else {
                outcome = 0
                seen = 0
            }
        }
    }

    /// An outcome the person was not shown yet.
    public var unseen: Bool { outcome > seen }
    /// A chat an agent started that lives under its starter only, not a row of the lists.
    public var isHiddenStarted: Bool { orchestraShown == false }
    /// A Bot or a group chat: the Bot tab's, not the chat lists'.
    public var isBotLike: Bool { bot != nil || isGroup }
    public var displayTitle: String { title.isEmpty ? "Nuova chat" : title }
    /// The project's folder name, or «Recenti» for a chat without a project.
    public var projectName: String { projectless ? "Recenti" : (cwd as NSString).lastPathComponent }
    /// What a Stop of this chat may name: the run shown, else a turn's residual work.
    public var stopTarget: StopTarget? {
        if let runID { return .run(runID: runID) }
        if let backgroundTurnID { return .background(turnID: backgroundTurnID) }
        return nil
    }
}

/// Wire 4: what a Stop names (`run.cancel`'s `target`).
public enum StopTarget: Hashable, Sendable {
    case run(runID: String)
    case admission(queueID: String, sendingRevision: UInt64)
    case background(turnID: String)

    public var json: JSONValue {
        switch self {
        case .run(let id): ["kind": "run", "runId": .string(id)]
        case .admission(let id, let revision): ["kind": "admission", "queueId": .string(id), "sendingRevision": .number(Double(revision))]
        case .background(let id): ["kind": "background", "turnId": .string(id)]
        }
    }
}

public struct StopAnswer: Decodable, Sendable, Hashable {
    public var cancelled: Bool
    public var stop: String
}

/// A question of a questionnaire (contracts/questions.ts).
public struct Question: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var question: String
    public var options: [String]
    public var descriptions: [String: String]?
    public var multiSelect: Bool?
    public var required: Bool?
    public var allowCustomAnswer: Bool?

    public init(id: String, question: String, options: [String], descriptions: [String: String]? = nil, multiSelect: Bool? = nil, required: Bool? = nil, allowCustomAnswer: Bool? = nil) {
        self.id = id
        self.question = question
        self.options = options
        self.descriptions = descriptions
        self.multiSelect = multiSelect
        self.required = required
        self.allowCustomAnswer = allowCustomAnswer
    }
}

/// A permission's choice (contracts/permissions.ts `PermissionOption`).
public struct PermissionOption: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var allow: Bool
    /// "once", "turn", "session", "persistent".
    public var scope: String
    public var description: String?

    public init(id: String, label: String, allow: Bool, scope: String, description: String? = nil) {
        self.id = id
        self.label = label
        self.allow = allow
        self.scope = scope
        self.description = description
    }

    /// What a request without options offers (`ONCE_OPTIONS`).
    public static let once: [PermissionOption] = [
        PermissionOption(id: "deny", label: "Nega", allow: false, scope: "once"),
        PermissionOption(id: "once", label: "Consenti una volta", allow: true, scope: "once"),
    ]
}

/// A request waiting for the person: a permission, or questions.
public struct Approval: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var conversationID: String
    public var runID: String
    public var title: String
    public var detail: String
    public var provider: ProviderID?
    public var resource: String?
    public var reason: String?
    public var questions: [Question]
    public var options: [PermissionOption]
    public var createdAt: Double?

    enum CodingKeys: String, CodingKey { case id, conversationId, runId, title, detail, provider, resource, reason, questions, options, createdAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        conversationID = try c.decode(String.self, forKey: .conversationId)
        runID = c.lenient(String.self, .runId) ?? ""
        title = c.lenient(String.self, .title) ?? ""
        detail = c.lenient(String.self, .detail) ?? ""
        provider = c.lenient(ProviderID.self, .provider)
        resource = c.lenient(String.self, .resource)
        reason = c.lenient(String.self, .reason)
        questions = c.lossy(Question.self, .questions)
        options = c.lossy(PermissionOption.self, .options)
        createdAt = c.number(.createdAt)
    }

    /// A permission (leave to do something) rather than questions to answer.
    public var isPermission: Bool { questions.isEmpty }
    /// The choices its card offers: its own, else allow once or deny.
    public var choices: [PermissionOption] { options.isEmpty ? PermissionOption.once : options }
}

public struct ProviderInfo: Decodable, Hashable, Sendable {
    public var id: ProviderID
    public var label: String
    public var available: Bool
}

/// What a Bot is doing, for its avatar: "idle", "reasoning", "writing", "tool", "agents", "approval".
public struct BotPulse: Decodable, Hashable, Sendable {
    public struct Event: Decodable, Hashable, Sendable {
        public var type: String
        public var at: Double
        public var status: String?
    }
    public var event: Event? = nil
    public var doing: String
    public var tool: String?
    public var at: Double
}

/// Wire 4: a row of the Outbox (`QueuedMessage`).
public struct QueuedMessage: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var conversationID: String
    public var text: String
    /// "queued", "sending", "uncertain", "sent", "removed".
    public var state: String
    public var revision: UInt64
    public var sendingRevision: UInt64?
    public var runID: String?
    public var error: String?
    enum CodingKeys: String, CodingKey { case id, conversationId, text, state, revision, sendingRevision, runId, error }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        conversationID = try c.decode(String.self, forKey: .conversationId)
        text = c.lenient(String.self, .text) ?? ""
        state = c.lenient(String.self, .state) ?? ""
        revision = UInt64(max(0, c.number(.revision) ?? 0))
        sendingRevision = c.number(.sendingRevision).map { UInt64(max(0, $0)) }
        runID = c.lenient(String.self, .runId)
        error = c.lenient(String.self, .error)
    }
    public var isPending: Bool { state == "queued" || state == "sending" || state == "uncertain" }
}

/// A project folder published by the Computer that owns it (core-client projects.rs).
public struct Project: Decodable, Hashable, Sendable, Identifiable {
    public var cwd: String
    public var pinned: Bool
    public var hidden: Bool
    public var chats: Int
    public var origin: String?
    public var branch: String?
    public var id: String { cwd }
    public var name: String { (cwd as NSString).lastPathComponent }
    enum CodingKeys: String, CodingKey { case cwd, pinned, hidden, chats, origin, branch }
    public init(cwd: String, pinned: Bool = false, hidden: Bool = false, chats: Int = 0, origin: String? = nil, branch: String? = nil) {
        self.cwd = cwd
        self.pinned = pinned
        self.hidden = hidden
        self.chats = chats
        self.origin = origin
        self.branch = branch
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        cwd = try c.decode(String.self, forKey: .cwd)
        pinned = c.lenient(Bool.self, .pinned) ?? false
        hidden = c.lenient(Bool.self, .hidden) ?? false
        chats = Int(c.number(.chats) ?? 0)
        origin = c.lenient(String.self, .origin)
        branch = c.lenient(String.self, .branch)
    }
}

public struct Projects: Decodable, Hashable, Sendable {
    public var items: [Project]
    public var total: Int
    public var defaultCwd: String?
    enum CodingKeys: String, CodingKey { case items, total, defaultCwd }
    public init(items: [Project], total: Int, defaultCwd: String?) {
        self.items = items
        self.total = total
        self.defaultCwd = defaultCwd
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = c.lossy(Project.self, .items).filter { $0.cwd.hasPrefix("/") }
        total = Int(c.number(.total) ?? Double(items.count))
        defaultCwd = c.lenient(String.self, .defaultCwd)
    }
}

/// Every chat (newest first), approvals, providers and what the Bots are doing.
public struct Bootstrap: Decodable, Sendable {
    public var projects: Projects?
    public var conversations: [Conversation]
    public var approvals: [Approval]
    public var defaultCwd: String
    public var providers: [ProviderInfo]
    public var maxRuns: Int?
    public var outbox: [QueuedMessage]
    public var pulses: [String: BotPulse]
    /// Each chat's pull requests, as last read.
    public var pullRequests: PullRequestMap
    /// "laptop", "desktop" or "server".
    public var machine: String?

    enum CodingKeys: String, CodingKey { case projects, conversations, approvals, defaultCwd, providers, maxRuns, outbox, pulses, pullRequests, machine }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        projects = c.lenient(Projects.self, .projects)
        // What is not a list of chats at all fails: the answer is not a bootstrap.
        conversations = try c.decode(LossyArray<Conversation>.self, forKey: .conversations).elements
        approvals = c.lossy(Approval.self, .approvals)
        defaultCwd = c.lenient(String.self, .defaultCwd) ?? ""
        providers = c.lossy(ProviderInfo.self, .providers)
        maxRuns = c.number(.maxRuns).map { Int($0) }
        outbox = c.lossy(QueuedMessage.self, .outbox)
        pulses = c.lenient([String: BotPulse].self, .pulses) ?? [:]
        pullRequests = PullRequests.map(c.lenient(JSONValue.self, .pullRequests))
        machine = c.lenient(String.self, .machine).flatMap { ["laptop", "desktop", "server"].contains($0) ? $0 : nil }
    }
}

/// What `conversation.read` answers.
public struct ReadMarker: Decodable, Sendable, Hashable {
    public var outcome: UInt64?
    public var seen: UInt64?
}

/// An attachment on the core's disk, by id (contracts `attachmentSchema`).
public struct AttachmentInfo: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var size: Int
    public var type: String
    public var isImage: Bool { type.hasPrefix("image/") }
}
