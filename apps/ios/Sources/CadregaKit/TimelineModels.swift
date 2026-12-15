import Foundation

// A conversation's timeline as the core sends it (core-client timeline.rs): its records (`Item`), the
// turns they belong to (`Turn`), the pages `timeline.page` answers (`TimelinePage`).

public struct ItemKind: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(from decoder: Decoder) throws { rawValue = (try? decoder.singleValueContainer().decode(String.self)) ?? "unknown" }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
    public static let user = ItemKind(rawValue: "user")
    public static let assistant = ItemKind(rawValue: "assistant")
    public static let reasoning = ItemKind(rawValue: "reasoning")
    public static let tool = ItemKind(rawValue: "tool")
    public static let notice = ItemKind(rawValue: "notice")
}

/// "running", "completed", "failed", "interrupted".
public struct ItemStatus: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(from decoder: Decoder) throws { rawValue = (try? decoder.singleValueContainer().decode(String.self)) ?? "unknown" }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
    public static let running = ItemStatus(rawValue: "running")
    public static let completed = ItemStatus(rawValue: "completed")
    public static let failed = ItemStatus(rawValue: "failed")
    public static let interrupted = ItemStatus(rawValue: "interrupted")
}

/// A part of a record's text: a tool's input and output, a thought's summary…
public struct ItemPart: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    /// "text", "reasoning", "input", "output", "progress", "diff", "plan", "error", "summary", "metadata".
    public var kind: String
    /// "text", "json", "diff".
    public var format: String
    public var label: String?
    public var text: String
    public var revision: Double
    public var order: Double

    public init(id: String, kind: String, format: String = "text", label: String? = nil, text: String = "", revision: Double = 0, order: Double = 0) {
        self.id = id
        self.kind = kind
        self.format = format
        self.label = label
        self.text = text
        self.revision = revision
        self.order = order
    }
    enum CodingKeys: String, CodingKey { case id, kind, format, label, text, revision, order }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = c.lenient(String.self, .kind) ?? ""
        format = c.lenient(String.self, .format) ?? "text"
        label = c.lenient(String.self, .label)
        text = c.lenient(String.self, .text) ?? ""
        revision = c.number(.revision) ?? 0
        order = c.number(.order) ?? 0
    }
}

public struct FileRef: Codable, Hashable, Sendable {
    public var path: String
}

/// What a tool record did, as the timeline words it ("command", "file.read", "agent"…).
public struct Activity: Codable, Hashable, Sendable {
    public var kind: String
    public var command: String?
    public var files: [FileRef]?
    public var queries: [String]?
    public var durationMs: Double?
    public var agentStatus: String?
    public var decision: String?
    /// An MCP tool's name and its server ("mcp"), and a file change's reach ("turn" for the whole turn's).
    public var tool: String?
    public var server: String?
    public var scope: String?
    /// An agent row that stands for a whole chat the agent started (contracts `StartedChat`).
    public var chat: StartedChatRef?
    enum CodingKeys: String, CodingKey { case kind, command, files, queries, durationMs, agentStatus, decision, tool, server, scope, chat }
    public init(kind: String, command: String? = nil) {
        self.kind = kind
        self.command = command
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = c.lenient(String.self, .kind) ?? ""
        command = c.lenient(String.self, .command)
        files = c.lenient([FileRef].self, .files)
        queries = c.lenient([String].self, .queries)
        durationMs = c.number(.durationMs)
        agentStatus = c.lenient(String.self, .agentStatus)
        decision = c.lenient(String.self, .decision)
        tool = c.lenient(String.self, .tool)
        server = c.lenient(String.self, .server)
        scope = c.lenient(String.self, .scope)
        chat = c.lenient(StartedChatRef.self, .chat)
    }

    /// A call of Orchestra's own tools (orchestra_start, orchestra_send, orchestra_list…), however
    /// a provider names it: «orchestra_start», «mcp__cadrega_orchestra__orchestra_start».
    public var orchestraTool: String? {
        let name = tool ?? ""
        guard server == "cadrega_orchestra" || name.contains("orchestra_") else { return nil }
        guard let range = name.range(of: "orchestra_", options: .backwards) else { return name.isEmpty ? nil : name }
        return String(name[range.lowerBound...])
    }
}

/// On a row of the starter's chat: the chat it stands for, and what runs it.
public struct StartedChatRef: Codable, Hashable, Sendable {
    public var id: String
    public var key: String?
    public var model: String?
    public var effort: String?
    public var role: String?
    public var detached: Bool?
}

/// The provider's own ids for a record (contracts `NativeReferences`): one message the provider
/// split in several records shares its `messageId`.
public struct NativeReferences: Codable, Hashable, Sendable {
    public var sessionId: String?
    public var threadId: String?
    public var turnId: String?
    public var itemId: String?
    public var messageId: String?
    public var assistantMessageId: String?
    public init(messageId: String? = nil) { self.messageId = messageId }
    enum CodingKeys: String, CodingKey { case sessionId, threadId, turnId, itemId, messageId, assistantMessageId }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = c.lenient(String.self, .sessionId)
        threadId = c.lenient(String.self, .threadId)
        turnId = c.lenient(String.self, .turnId)
        itemId = c.lenient(String.self, .itemId)
        messageId = c.lenient(String.self, .messageId)
        assistantMessageId = c.lenient(String.self, .assistantMessageId)
    }
}

public struct AgentLane: Codable, Hashable, Sendable {
    public var id: String
    public var name: String?
}

/// One record of a conversation: a message, a thought, a tool, a notice. `order` places it in the
/// journal and never changes; `seq` is the last event that changed it.
/// An image or file produced or read by a tool step (`packages/contracts/src/activity.ts` `MediaRef`).
public struct MediaRef: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var size: Double
    public var type: String
    public var width: Double?
    public var height: Double?
    public var origin: String
    public var action: String
    public var loading: Bool?

    public static let imageTypes: Set<String> = ["image/png", "image/jpeg", "image/gif", "image/webp"]

    public init(id: String, name: String, size: Double = 0, type: String = "image/png", width: Double? = nil, height: Double? = nil, origin: String = "agent", action: String = "read", loading: Bool? = nil) {
        self.id = id
        self.name = name
        self.size = size
        self.type = type
        self.width = width
        self.height = height
        self.origin = origin
        self.action = action
        self.loading = loading
    }

    enum CodingKeys: String, CodingKey { case id, name, size, type, width, height, origin, action, loading }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(String.self, .name) ?? ""
        size = c.number(.size) ?? 0
        type = c.lenient(String.self, .type) ?? ""
        width = c.number(.width)
        height = c.number(.height)
        origin = c.lenient(String.self, .origin) ?? "agent"
        action = c.lenient(String.self, .action) ?? "read"
        loading = c.lenient(Bool.self, .loading)
    }

    /// Shown in inline timeline thumbnail strips (matching desktop `rows.rs` `IMAGE_TYPES`).
    public var isThumbImage: Bool {
        loading != true && !id.isEmpty && Self.imageTypes.contains(type.lowercased())
    }
}

/// What the new session received of the turns it had missed. Only counts and positions travel.
public struct BridgeReceipt: Codable, Hashable, Sendable {
    public var mode: String
    public var missed: UInt64
    public var fromOrdinal: UInt64
    public var toOrdinal: UInt64
    public var afterSeq: UInt64
    public var throughSeq: UInt64
    public var providers: [ProviderID]
    public var chars: UInt64
    public var truncated: Bool
    public var masked: UInt64
    public var lost: String?

    enum CodingKeys: String, CodingKey {
        case mode, missed, fromOrdinal, toOrdinal, afterSeq, throughSeq, providers, chars, truncated, masked, lost
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mode = try c.decodeIfPresent(String.self, forKey: .mode) ?? ""
        missed = try c.decodeIfPresent(UInt64.self, forKey: .missed) ?? 0
        fromOrdinal = try c.decodeIfPresent(UInt64.self, forKey: .fromOrdinal) ?? 0
        toOrdinal = try c.decodeIfPresent(UInt64.self, forKey: .toOrdinal) ?? 0
        afterSeq = try c.decodeIfPresent(UInt64.self, forKey: .afterSeq) ?? 0
        throughSeq = try c.decodeIfPresent(UInt64.self, forKey: .throughSeq) ?? 0
        providers = try c.decodeIfPresent([ProviderID].self, forKey: .providers) ?? []
        chars = try c.decodeIfPresent(UInt64.self, forKey: .chars) ?? 0
        truncated = try c.decodeIfPresent(Bool.self, forKey: .truncated) ?? false
        masked = try c.decodeIfPresent(UInt64.self, forKey: .masked) ?? 0
        lost = try c.decodeIfPresent(String.self, forKey: .lost)
    }

    /// The wording in WorkLog.tsx and transcript's bridge_words. Leave future modes unlabelled.
    var words: String? {
        switch mode {
        case "short_bridge":
            let turns = missed == 1 ? "il turno" : "i \(missed) turni"
            return "il nuovo modello ha ricevuto in breve \(turns) che non aveva visto"
        case "long_index":
            return "il nuovo modello ha ricevuto l'indice dei \(missed) turni che non aveva visto e li legge dalla cronologia se servono"
        case "history_off":
            let turns = missed == 1 ? "il turno precedente" : "i \(missed) turni precedenti"
            return "cronologia spenta: il nuovo modello non vede \(turns)"
        default:
            return nil
        }
    }
}

public struct TimelineItem: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var conversationId: String
    public var runId: String
    public var kind: ItemKind
    public var title: String
    public var text: String
    public var status: ItemStatus
    public var provider: ProviderID?
    public var order: Double
    public var seq: Double
    public var turnId: String?
    public var parts: [ItemPart]?
    public var attachments: [AttachmentInfo]?
    /// Media attached to a tool/activity record (screenshots, renders, images read or created).
    public var media: [MediaRef]?
    /// "commentary" or "final", when the provider says.
    public var responsePhase: String?
    public var createdAt: Double?
    /// A question to the person (`state`: "pending", "answered", …), kept whole.
    public var questionnaire: JSONValue?
    public var activity: Activity?
    public var agent: AgentLane?
    public var parentItemId: String?
    /// A message the person sent during a run (queue id, delivery…), kept whole.
    public var userInput: JSONValue?
    public var failure: JSONValue?
    /// On «Modello» (also via item.update) or a standalone «Continuità» notice.
    public var bridge: BridgeReceipt?
    /// A message to or from another Bot (`from`, `to`…), kept whole: a line in a Bot's chat, never a bubble.
    public var botMessage: JSONValue?
    /// Only this typed field identifies a call notice. A spoken message remains a message.
    public var call: VoiceCallCard?
    public var voice: Bool?
    public var voiceCallId: String?
    public var saidAt: Double?
    /// A routine's line (its creation, a change, a run's opening), kept whole.
    public var routine: JSONValue?
    public var reactions: JSONValue?
    /// The message this one answers, as the chat shows it above the answer.
    public var replyTo: ReplyRef?
    public var native: NativeReferences?
    /// The whole text's length, in code points, when the core cut what it sent.
    public var length: Double?

    public init(id: String, conversationId: String = "", runId: String = "", kind: ItemKind, title: String = "", text: String = "", status: ItemStatus = .completed, order: Double = 0, seq: Double = 0, call: VoiceCallCard? = nil) {
        self.id = id
        self.conversationId = conversationId
        self.runId = runId
        self.kind = kind
        self.title = title
        self.text = text
        self.status = status
        self.order = order
        self.seq = seq
        self.call = call
    }

    enum CodingKeys: String, CodingKey {
        case id, conversationId, runId, kind, title, text, status, provider, order, seq, turnId, parts, attachments, media
        case responsePhase, createdAt, questionnaire, activity, agent, parentItemId, userInput, failure, bridge
        case botMessage, call, voice, voiceCallId, saidAt, routine, reactions, replyTo, native, length
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        conversationId = c.lenient(String.self, .conversationId) ?? ""
        runId = c.lenient(String.self, .runId) ?? ""
        kind = try c.decode(ItemKind.self, forKey: .kind)
        title = c.lenient(String.self, .title) ?? ""
        text = c.lenient(String.self, .text) ?? ""
        status = c.lenient(ItemStatus.self, .status) ?? .completed
        provider = c.lenient(ProviderID.self, .provider)
        order = c.number(.order) ?? 0
        seq = c.number(.seq) ?? 0
        turnId = c.lenient(String.self, .turnId)
        parts = c.lenient(LossyArray<ItemPart>.self, .parts)?.elements
        attachments = c.lenient(LossyArray<AttachmentInfo>.self, .attachments)?.elements
        media = c.lenient(LossyArray<MediaRef>.self, .media)?.elements
        responsePhase = c.lenient(String.self, .responsePhase)
        createdAt = c.number(.createdAt)
        questionnaire = c.lenient(JSONValue.self, .questionnaire).flatMap { $0.isNull ? nil : $0 }
        activity = c.lenient(Activity.self, .activity)
        // A malformed card or child reference must never turn into a root call or generic notice.
        call = try c.decodeIfPresent(VoiceCallCard.self, forKey: .call)
        if call != nil {
            agent = try c.decodeIfPresent(AgentLane.self, forKey: .agent)
            parentItemId = try c.decodeIfPresent(String.self, forKey: .parentItemId)
        } else {
            agent = c.lenient(AgentLane.self, .agent)
            parentItemId = c.lenient(String.self, .parentItemId)
        }
        userInput = c.lenient(JSONValue.self, .userInput).flatMap { $0.isNull ? nil : $0 }
        bridge = c.lenient(BridgeReceipt.self, .bridge)
        failure = c.lenient(JSONValue.self, .failure).flatMap { $0.isNull ? nil : $0 }
        botMessage = c.lenient(JSONValue.self, .botMessage).flatMap { $0.isNull ? nil : $0 }
        voice = c.lenient(Bool.self, .voice)
        voiceCallId = c.lenient(String.self, .voiceCallId)
        saidAt = c.number(.saidAt)
        routine = c.lenient(JSONValue.self, .routine).flatMap { $0.isNull ? nil : $0 }
        reactions = c.lenient(JSONValue.self, .reactions).flatMap { $0.isNull ? nil : $0 }
        replyTo = c.lenient(ReplyRef.self, .replyTo)
        native = c.lenient(NativeReferences.self, .native)
        length = c.number(.length)
    }

    /// Compute the body at display time so a live receipt never changes the original text.
    /// «Continuità» already has the receipt in its own text.
    public var noticeText: String {
        guard title == "Modello", let words = bridge?.words, !text.contains(words) else { return text }
        return "\(text) · \(words)"
    }

    /// The kinds of part a record's body is made of (contracts `withParts`).
    public static let bodyPartKinds: Set<String> = ["text", "reasoning", "output"]

    /// What the record says: its text, else its body parts joined (a provider that streams a message
    /// as parts leaves `text` to the client), else its title.
    public var displayText: String {
        if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return text }
        let body = (parts ?? []).filter { Self.bodyPartKinds.contains($0.kind) }.map(\.text).filter { !$0.isEmpty }
        if !body.isEmpty { return body.joined(separator: "\n\n") }
        if kind == .assistant || kind == .notice { return title }
        return ""
    }

    /// A child's record (a subagent's lane): never in the chat's own rows.
    public var isChild: Bool { agent != nil || parentItemId != nil }

    /// `questionnaire.state`.
    public var questionnaireState: String? { questionnaire?["state"]?.string }
    /// The record is a subagent's, not the main lane's.
    public var isAgentLane: Bool { agent != nil }
    public var isRunning: Bool { status == .running }
    /// Non-loading image media attached to this record.
    public var imageMedia: [MediaRef] { (media ?? []).filter(\.isThumbImage) }

    /// Delivery status of a message sent while a turn was running (`pending`, `provider`, `input_channel`,
    /// `new_turn`, `withdrawn`, `not_sent`, `unconfirmed`).
    public var userInputDelivery: String? { userInput?["delivery"]?.string }
    /// Timestamp (ms) when the agent actually read a steering message.
    public var userInputSeenAt: Double? { userInput?["seenAt"]?.number }
    /// True while a steering message is still waiting to be read by the running turn.
    public var userInputAwaiting: Bool { userInput?["awaiting"]?.bool == true && userInputSeenAt == nil }
    /// Taken back before the agent read it (desktop `UserMessage.tsx:60`): must not appear as a sent bubble.
    public var isWithdrawnUserInput: Bool { userInputDelivery == "withdrawn" && userInputSeenAt == nil }
}

/// "running", "completed", "failed", "interrupted".
public struct TurnStatus: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(from decoder: Decoder) throws { rawValue = (try? decoder.singleValueContainer().decode(String.self)) ?? "unknown" }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
    public static let running = TurnStatus(rawValue: "running")
    public static let completed = TurnStatus(rawValue: "completed")
    public static let failed = TurnStatus(rawValue: "failed")
    public static let interrupted = TurnStatus(rawValue: "interrupted")
}

/// One turn of a run: its clock and its state.
public struct Turn: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var conversationId: String
    public var runId: String
    public var selection: ModelSelection?
    public var effectiveModel: String?
    public var sessionBindingId: String?
    public var sessionGeneration: Int?
    public var status: TurnStatus
    public var startedAt: Double?
    public var endedAt: Double?
    /// "working", "waiting_for_agents".
    public var phase: String?
    public var failureMessage: String?
    enum CodingKeys: String, CodingKey {
        case id, conversationId, runId, selection, effectiveModel, sessionBindingId, sessionGeneration
        case status, startedAt, endedAt, phase, failure
    }
    public init(id: String, status: TurnStatus, startedAt: Double? = nil) {
        self.id = id
        conversationId = ""
        runId = ""
        self.status = status
        self.startedAt = startedAt
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        conversationId = c.lenient(String.self, .conversationId) ?? ""
        runId = c.lenient(String.self, .runId) ?? ""
        selection = c.lenient(ModelSelection.self, .selection)
        effectiveModel = c.lenient(String.self, .effectiveModel)
        sessionBindingId = c.lenient(String.self, .sessionBindingId)
        sessionGeneration = c.number(.sessionGeneration).map { Int($0) }
        status = c.lenient(TurnStatus.self, .status) ?? .completed
        startedAt = c.number(.startedAt)
        endedAt = c.number(.endedAt)
        phase = c.lenient(String.self, .phase)
        failureMessage = c.lenient(JSONValue.self, .failure)?["message"]?.string
    }
}

/// What `timeline.page` answers: records in order, the turns of exactly their runs, the context
/// usage view, and where the window may go on (`before`: an order).
public struct TimelinePage: Decodable, Sendable {
    public var items: [TimelineItem]
    public var before: Double?
    public var after: Double?
    public var turns: [Turn]
    /// Live context window usage per session and active turn (`packages/contracts/src/context.ts`).
    public var context: ContextView?
    /// Wire 4: the chat's committed «letta» pair, on its newest page only.
    public var outcome: UInt64?
    enum CodingKeys: String, CodingKey { case items, before, after, turns, context, state }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = c.lossy(TimelineItem.self, .items)
        before = c.number(.before)
        after = c.number(.after)
        turns = c.lossy(Turn.self, .turns)
        context = c.lenient(ContextView.self, .context)
        outcome = (c.lenient(JSONValue.self, .state)?["outcome"]?.number).map { UInt64(max(0, $0)) }
    }
}
