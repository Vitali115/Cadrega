import Foundation

/// One event of a conversation's journal, as saved (core-client push.rs `SavedEvent`).
public enum JournalEvent: Sendable {
    /// A chat as it now is: made, renamed, started, ended, read. Every window gets these.
    case conversation(Conversation)
    case itemStart(TimelineItem)
    case itemDelta(conversationID: String, itemID: String, text: String)
    case itemPart(conversationID: String, itemID: String, part: ItemPart, replace: Bool)
    case itemUpdate(conversationID: String, itemID: String, patch: [String: JSONValue])
    case itemComplete(conversationID: String, itemID: String, status: ItemStatus)
    case turnStarted(conversationID: String, turn: Turn)
    case turnPhase(conversationID: String, turnID: String, phase: String)
    case turnCompleted(conversationID: String, turnID: String, status: TurnStatus, endedAt: Double, failure: String?)
    case sessionBound(conversationID: String, session: ContextSession, context: EventContextRef?)
    case contextUpdated(conversationID: String, observation: ContextObservation, context: EventContextRef?)
    case outboxUpdated(conversationID: String, message: QueuedMessage)
    /// Any other event (`workspace.diff`…), or one that does not read as its type.
    case other(kind: String, conversationID: String?)

    /// An event about one record (item.start, delta, part, update, complete): it belongs to a lane.
    public var isItemEvent: Bool {
        switch self {
        case .itemStart, .itemDelta, .itemPart, .itemUpdate, .itemComplete: true
        default: false
        }
    }

    public var conversationID: String? {
        switch self {
        case .conversation(let c): c.id
        case .itemStart(let item): item.conversationId
        case .itemDelta(let id, _, _), .itemPart(let id, _, _, _), .itemUpdate(let id, _, _), .itemComplete(let id, _, _): id
        case .turnStarted(let id, _), .turnPhase(let id, _, _), .turnCompleted(let id, _, _, _, _): id
        case .sessionBound(let id, _, _), .contextUpdated(let id, _, _), .outboxUpdated(let id, _): id
        case .other(_, let id): id
        }
    }
}

public struct SavedEvent: Decodable, Sendable {
    public var seq: Double
    /// The lane: an execution's id, or "root".
    public var scope: String
    public var event: JournalEvent

    enum Keys: String, CodingKey {
        case type, seq, context, conversation, item, conversationId, itemId, text, part, operation, revision, patch, status
        case turn, turnId, phase, endedAt, failure, session, observation, message
    }
    struct PartDescriptor: Decodable {
        var id: String
        var kind: String?
        var format: String?
        var label: String?
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        seq = c.number(.seq) ?? 0
        scope = c.lenient(JSONValue.self, .context)?["scope"]?.string ?? "root"
        let kind = c.lenient(String.self, .type) ?? ""
        // The chat it is about: its own field, else its record's (an item.start carries it there).
        let chat = c.lenient(String.self, .conversationId) ?? c.lenient(JSONValue.self, .item)?["conversationId"]?.string
        do {
            switch kind {
            case "conversation":
                event = .conversation(try c.decode(Conversation.self, forKey: .conversation))
            case "item.start":
                var item = try c.decode(TimelineItem.self, forKey: .item)
                // `order` is absent on item.start: the client sets it from the event's seq.
                if item.order == 0 { item.order = seq }
                item.seq = seq
                event = .itemStart(item)
            case "item.delta":
                event = .itemDelta(conversationID: try c.decode(String.self, forKey: .conversationId), itemID: try c.decode(String.self, forKey: .itemId), text: c.lenient(String.self, .text) ?? "")
            case "item.part":
                let descriptor = try c.decode(PartDescriptor.self, forKey: .part)
                let part = ItemPart(id: descriptor.id, kind: descriptor.kind ?? "", format: descriptor.format ?? "text", label: descriptor.label, text: c.lenient(String.self, .text) ?? "", revision: c.number(.revision) ?? 0, order: seq)
                event = .itemPart(conversationID: try c.decode(String.self, forKey: .conversationId), itemID: try c.decode(String.self, forKey: .itemId), part: part, replace: c.lenient(String.self, .operation) == "replace")
            case "item.update":
                event = .itemUpdate(conversationID: try c.decode(String.self, forKey: .conversationId), itemID: try c.decode(String.self, forKey: .itemId), patch: c.lenient([String: JSONValue].self, .patch) ?? [:])
            case "item.complete":
                event = .itemComplete(conversationID: try c.decode(String.self, forKey: .conversationId), itemID: try c.decode(String.self, forKey: .itemId), status: try c.decode(ItemStatus.self, forKey: .status))
            case "turn.started":
                event = .turnStarted(conversationID: try c.decode(String.self, forKey: .conversationId), turn: try c.decode(Turn.self, forKey: .turn))
            case "turn.phase":
                event = .turnPhase(conversationID: try c.decode(String.self, forKey: .conversationId), turnID: try c.decode(String.self, forKey: .turnId), phase: try c.decode(String.self, forKey: .phase))
            case "turn.completed":
                event = .turnCompleted(conversationID: try c.decode(String.self, forKey: .conversationId), turnID: try c.decode(String.self, forKey: .turnId), status: try c.decode(TurnStatus.self, forKey: .status), endedAt: c.number(.endedAt) ?? Date().timeIntervalSince1970 * 1000, failure: c.lenient(JSONValue.self, .failure)?["message"]?.string)
            case "session.bound":
                event = .sessionBound(
                    conversationID: try c.decode(String.self, forKey: .conversationId),
                    session: try c.decode(ContextSession.self, forKey: .session),
                    context: c.lenient(EventContextRef.self, .context)
                )
            case "context.updated":
                event = .contextUpdated(
                    conversationID: try c.decode(String.self, forKey: .conversationId),
                    observation: try c.decode(ContextObservation.self, forKey: .observation),
                    context: c.lenient(EventContextRef.self, .context)
                )
            case "outbox.updated":
                let message = try c.decode(QueuedMessage.self, forKey: .message)
                let convID = c.lenient(String.self, .conversationId) ?? message.conversationID
                event = .outboxUpdated(conversationID: convID, message: message)
            default:
                event = .other(kind: kind, conversationID: chat)
            }
        } catch {
            // A timeline event that does not read as its type: kept as such, so the batch around it still arrives.
            event = .other(kind: kind, conversationID: chat)
        }
    }
}

/// The owner of a voice event and the opening of its global /events socket that delivered it.
public struct VoicePushSource: Sendable, Hashable {
    public let computerID: String
    public let clientID: String
    public let generation: UInt64
}

/// What the core pushes on /events (`Push` in packages/contracts/src/index.ts), read by its `type`.
public struct MobileNotice: Decodable, Sendable, Equatable {
    let eid: String
    let kind: MobilePushKind
    let conversationId: String
    let subjectId: String?
    let at: UInt64

    var valid: Bool {
        PushWire.opaque(eid) && PushWire.destination(conversationId, subjectId) && JSONValue.isWireNumber(Double(at))
    }
}

public enum Push: Sendable {
    case mobileNotice(MobileNotice)
    case events([SavedEvent])
    /// Every approval waiting, whenever one comes or goes.
    case approvals([Approval])
    case projects(Projects)
    case sidebar(SidebarState, revision: UInt64, clientID: String?)
    case botPulse(conversationID: String, pulse: BotPulse?)
    case voiceCallState(VoiceCallState)
    /// An incoming invitation, including an authorized callback to an ordinary chat.
    case voiceCallRing(VoiceCallRing)
    case voiceCallTranscript(conversationID: String, callID: String, entry: VoiceCallEntry)
    case voiceNote(conversationID: String, callID: String, note: VoiceCallNote)
    /// A possible echo during an existing call. Explicit null withdraws the offer.
    case voiceOffer(conversationID: String, callID: String, offer: VoiceOffer?)
    /// The chats whose pull requests changed; an empty list means the chat has none any more.
    case pullRequests(PullRequestMap)
    /// A chat's agents, processes and started chats, whenever one of them changes.
    case executions(conversationID: String, executions: [ExecutionSummary])
    /// The provider accounts changed: the catalog is read again.
    case accounts
    /// A page of Spazio was made, changed, trashed, restored or deleted (`kind`), by anyone.
    case spazio(kind: String, pageID: String, revision: Int?)
    /// A canvas was made, changed or deleted, or one of its boards' previews was made.
    case canvas(kind: String, artifactID: String?)
    /// A generation of Immagini changed: its outputs arrived, or it was deleted.
    case imagine
    /// A browser tab on this Computer changed state (or closed).
    case browserState(BrowserPageState)
    /// The «Browser da altri Computer» switch changed on this Computer.
    case browserAccess(BrowserAccess)
    /// Made by this side: the stream came back after a break, and what was pushed meanwhile is lost.
    case reset
    /// The core cannot serve its storage: the diagnosis for the person.
    case storageFailure(String)
    case other(kind: String)

    public static func decode(_ data: Data) -> Push {
        do {
            return try JSONDecoder().decode(Wire.self, from: mendSurrogates(data)).push
        } catch {
            return .other(kind: "unreadable")
        }
    }

    public static func decode(text: String) -> Push { decode(Data(text.utf8)) }

    public var kind: String {
        switch self {
        case .mobileNotice: "mobile.notice"
        case .events: "events"
        case .approvals: "approvals"
        case .projects: "projects"
        case .sidebar: "sidebar"
        case .botPulse: "bot.pulse"
        case .voiceCallState: "voice.call.state"
        case .voiceCallRing: "voice.call.ring"
        case .voiceCallTranscript: "voice.call.transcript"
        case .voiceNote: "voice.note"
        case .voiceOffer: "voice.offer"
        case .pullRequests: "pullRequests"
        case .executions: "executions"
        case .accounts: "accounts"
        case .spazio: "spazio"
        case .canvas: "canvas"
        case .imagine: "imagine"
        case .browserState: "browserState"
        case .browserAccess: "browserAccess"
        case .reset, .storageFailure: "reset"
        case .other(let kind): kind
        }
    }

    struct Wire: Decodable {
        var push: Push
        enum Keys: String, CodingKey {
            case type, events, approvals, projects, sidebar, revision, clientId, conversationId, pulse, only, error
            case kind, pageId, artifactId, conversations, executions, state, access, call, callId, entry, offer
        }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            let kind = c.lenient(String.self, .type) ?? ""
            switch kind {
            case "mobile.notice":
                let fields = try [String: JSONValue](from: decoder)
                let notice = try MobileNotice(from: decoder)
                guard Set(fields.keys).isSubset(of: ["type", "eid", "kind", "conversationId", "subjectId", "at"]),
                      fields["subjectId"]?.isNull != true, notice.valid else {
                    push = .other(kind: "invalid")
                    return
                }
                push = .mobileNotice(notice)
            case "events":
                push = .events(c.lossy(SavedEvent.self, .events))
            case "approvals":
                push = .approvals(c.lossy(Approval.self, .approvals))
            case "projects":
                if let projects = c.lenient(Projects.self, .projects) { push = .projects(projects) } else { push = .other(kind: kind) }
            case "sidebar":
                if let state = c.lenient(SidebarState.self, .sidebar) {
                    push = .sidebar(state, revision: UInt64(max(0, c.number(.revision) ?? 0)), clientID: c.lenient(String.self, .clientId))
                } else { push = .other(kind: kind) }
            case "bot.pulse":
                if let id = c.lenient(String.self, .conversationId) {
                    push = .botPulse(conversationID: id, pulse: c.lenient(BotPulse.self, .pulse))
                } else { push = .other(kind: kind) }
            case "voice.call.state":
                if let call = c.lenient(VoiceCallState.self, .call), !call.id.isEmpty, !call.conversationId.isEmpty {
                    push = .voiceCallState(call)
                } else { push = .other(kind: kind) }
            case "voice.call.ring":
                if let ring = try? VoiceCallRing(from: decoder), !ring.callId.isEmpty, !ring.conversationId.isEmpty {
                    push = .voiceCallRing(ring)
                } else { push = .other(kind: kind) }
            case "voice.call.transcript", "voice.note", "voice.offer":
                guard let chat = c.lenient(String.self, .conversationId), !chat.isEmpty,
                      let call = c.lenient(String.self, .callId), !call.isEmpty else {
                    push = .other(kind: kind)
                    return
                }
                if kind == "voice.call.transcript", let entry = c.lenient(VoiceCallEntry.self, .entry) {
                    push = .voiceCallTranscript(conversationID: chat, callID: call, entry: entry)
                } else if kind == "voice.note", let note = try? VoiceCallNote(from: decoder) {
                    push = .voiceNote(conversationID: chat, callID: call, note: note)
                } else if kind == "voice.offer", let offer = c.lenient(VoiceOffer.self, .offer) {
                    push = .voiceOffer(conversationID: chat, callID: call, offer: offer)
                } else if kind == "voice.offer", (try? c.decodeNil(forKey: .offer)) == true {
                    push = .voiceOffer(conversationID: chat, callID: call, offer: nil)
                } else { push = .other(kind: kind) }
            case "pullRequests":
                push = .pullRequests(PullRequests.map(c.lenient(JSONValue.self, .conversations)))
            case "executions":
                if let id = c.lenient(String.self, .conversationId) {
                    push = .executions(conversationID: id, executions: c.lossy(ExecutionSummary.self, .executions))
                } else { push = .other(kind: kind) }
            case "accounts":
                push = c.lenient(String.self, .only) == "needs" ? .other(kind: kind) : .accounts
            case "spazio":
                if let page = c.lenient(String.self, .pageId) {
                    push = .spazio(kind: c.lenient(String.self, .kind) ?? "updated", pageID: page, revision: c.number(.revision).map { Int($0) })
                } else { push = .other(kind: kind) }
            case "canvas":
                push = .canvas(kind: c.lenient(String.self, .kind) ?? "updated", artifactID: c.lenient(String.self, .artifactId))
            case "imagine":
                push = .imagine
            case "browserState":
                if let state = c.lenient(BrowserPageState.self, .state) { push = .browserState(state) } else { push = .other(kind: kind) }
            case "browserAccess":
                if let access = c.lenient(BrowserAccess.self, .access) { push = .browserAccess(access) } else { push = .other(kind: kind) }
            case "reset":
                if let error = c.lenient(String.self, .error) { push = .storageFailure(error) } else { push = .reset }
            default:
                push = .other(kind: kind)
            }
        }
    }
}
