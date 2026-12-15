import Foundation

/// What the chat screen draws, in order: messages, folded work, notices, questions.
public enum TimelineRow: Identifiable, Hashable, Sendable {
    case user(TimelineItem)
    case assistant(TimelineItem)
    /// Consecutive thoughts and tools of a turn, folded into one card.
    case work(id: String, steps: [TimelineItem])
    case notice(TimelineItem)
    case question(TimelineItem)
    /// A message between this chat and a chat it started (or its starter), or between Bots: a card.
    case message(TimelineItem)
    /// A note of Orchestra's own the agent was sent («[Orchestra: …]»): a line, never the person's bubble.
    case orchestra(TimelineItem)

    public var id: String {
        switch self {
        case .user(let item), .assistant(let item), .notice(let item), .question(let item), .message(let item), .orchestra(let item): item.id
        case .work(let id, _): "work-\(id)"
        }
    }
}

/// A conversation's records and turns, kept from its pages and its live events (the reducer the
/// desktop timeline runs: item.start / delta / part / update / complete, turn.started / phase /
/// completed). Pure: the chat screen's `ChatTimeline` feeds it.
public struct TimelineState: Sendable {
    public let conversationID: String
    public private(set) var items: [TimelineItem] = []
    private var index: [String: Int] = [:]
    public private(set) var turns: [String: Turn] = [:]
    /// The chat as its last `conversation` event said it.
    public private(set) var conversation: Conversation?
    /// Where older records go on, as an order; nil: the history is whole.
    public private(set) var before: Double?
    /// Wire 4: the outcome the newest page counted, for «letta».
    public private(set) var outcome: UInt64?
    /// Moves at every change: what a list follows to keep its bottom in view.
    public private(set) var changes = 0

    public init(conversationID: String) { self.conversationID = conversationID }

    public var hasOlder: Bool { before != nil }

    /// A page read: the newest replaces what is known of its records; an older one goes before.
    public mutating func merge(_ page: TimelinePage, older: Bool) {
        for item in page.items where item.conversationId.isEmpty || item.conversationId == conversationID { upsert(item) }
        for turn in page.turns { turns[turn.id] = turn }
        if older || items.count <= page.items.count { before = page.before }
        if !older, let outcome = page.outcome { self.outcome = outcome }
        changes += 1
    }

    /// One saved event of the chat's socket, as the desktop's window applies it (client items.ts
    /// `mergeItemEvent`): a child lane's events stay out of the root timeline, and an event older
    /// than what a record already holds (one buffered while its page was read) changes nothing,
    /// so a stale `item.start` never empties a message the page already brought whole.
    @discardableResult
    public mutating func apply(_ saved: SavedEvent) -> Bool {
        if saved.scope != "root", saved.event.isItemEvent { return false }
        return apply(saved.event, seq: saved.seq)
    }

    /// One live event; answers whether it changed anything here. `seq`, when known, is the event's
    /// place in the journal: what a record already holds at or past it is not applied again.
    @discardableResult
    public mutating func apply(_ event: JournalEvent, seq: Double? = nil) -> Bool {
        guard event.conversationID == conversationID else { return false }
        func fresh(_ at: Int) -> Bool {
            guard let seq, seq > 0 else { return true }
            return items[at].seq < seq
        }
        func stamp(_ at: Int) { if let seq, seq > 0 { items[at].seq = seq } }
        switch event {
        case .conversation(let chat):
            conversation = chat
        case .itemStart(let item):
            if let at = index[item.id] {
                // Read already (by a page or an earlier start): an older or repeated start is stale.
                guard fresh(at) else { return false }
            }
            upsert(item)
        case .itemDelta(_, let itemID, let text):
            guard let at = index[itemID], fresh(at) else { return false }
            items[at].text += text
            if let length = items[at].length { items[at].length = length + Double(text.unicodeScalars.count) }
            stamp(at)
        case .itemPart(_, let itemID, let part, let replace):
            guard let at = index[itemID], fresh(at) else { return false }
            var parts = items[at].parts ?? []
            if let p = parts.firstIndex(where: { $0.id == part.id }) {
                if parts[p].revision >= part.revision, part.revision > 0 { return false }
                parts[p].text = replace ? part.text : parts[p].text + part.text
                parts[p].revision = part.revision
                if let label = part.label { parts[p].label = label }
            } else {
                parts.append(part)
            }
            items[at].parts = parts
            // The record's body is its text, reasoning and output parts (contracts `withParts`).
            let body = parts.filter { TimelineItem.bodyPartKinds.contains($0.kind) }
            if !body.isEmpty { items[at].text = body.map(\.text).joined(separator: "\n\n") }
            stamp(at)
        case .itemUpdate(_, let itemID, let patch):
            guard let at = index[itemID], fresh(at), let merged = Self.patched(items[at], with: patch) else { return false }
            items[at] = merged
            stamp(at)
        case .itemComplete(_, let itemID, let status):
            guard let at = index[itemID], fresh(at) else { return false }
            items[at].status = status
            stamp(at)
        case .turnStarted(_, let turn):
            turns[turn.id] = turn
        case .turnPhase(_, let turnID, let phase):
            turns[turnID]?.phase = phase
        case .turnCompleted(_, let turnID, let status, let endedAt, let failure):
            if turns[turnID] == nil { turns[turnID] = Turn(id: turnID, status: status) }
            turns[turnID]?.status = status
            turns[turnID]?.endedAt = endedAt
            turns[turnID]?.failureMessage = failure
            // Records still marked running when their turn ended ended with it.
            for i in items.indices where items[i].turnId == turnID && items[i].status == .running {
                items[i].status = status == .completed ? .completed : ItemStatus(rawValue: status.rawValue)
            }
        case .sessionBound, .contextUpdated, .outboxUpdated, .other:
            return false
        }
        changes += 1
        return true
    }

    /// A record's fields changed: whatever the patch carries, as the web client spreads it.
    static func patched(_ item: TimelineItem, with patch: [String: JSONValue]) -> TimelineItem? {
        guard var object = (try? JSONValue.encoding(item))?.object else { return nil }
        for (key, value) in patch where key != "id" {
            // A patch's activity, agent and native references add to what the record had.
            // patch.call is a complete replacement. An omitted title or summary clears the old one.
            if ["activity", "agent", "native"].contains(key), let new = value.object, var old = object[key]?.object {
                for (k, v) in new { old[k] = v }
                object[key] = .object(old)
            } else {
                object[key] = value
            }
        }
        return try? JSONValue.object(object).decode(TimelineItem.self)
    }

    private mutating func upsert(_ item: TimelineItem) {
        if let at = index[item.id] {
            // What live events brought past the page's read stays: the newer of the two wins.
            if item.seq > 0, items[at].seq > item.seq { return }
            var next = item
            // A record read again keeps the place it has.
            if items[at].order != 0 { next.order = items[at].order }
            items[at] = next
            return
        }
        // Mostly the newest: appended; an older page's records go where their order puts them.
        if let last = items.last, last.order > item.order {
            let at = items.firstIndex { $0.order > item.order } ?? items.endIndex
            items.insert(item, at: at)
            index = Dictionary(uniqueKeysWithValues: items.enumerated().map { ($1.id, $0) })
        } else {
            index[item.id] = items.count
            items.append(item)
        }
    }

    /// A turn is running in this chat, as its turns say.
    public var runningTurn: Turn? { turns.values.filter { $0.status == .running }.max { ($0.startedAt ?? 0) < ($1.startedAt ?? 0) } }

    /// The records as rows: thoughts and tools between two messages folded into one card; a
    /// subagent's own records left to its tool row.
    public var rows: [TimelineRow] { rows(for: conversation) }

    /// Also used for «Mostra attività», with the latest profile from this Mac.
    public func rows(for chat: Conversation?) -> [TimelineRow] {
        var rows: [TimelineRow] = []
        var work: [TimelineItem] = []
        func flush() {
            guard let first = work.first else { return }
            rows.append(.work(id: first.id, steps: work))
            work = []
        }
        // A sent card tells its own tool call (`botMessage.call`): that call is drawn once, as the card.
        let told = Set(items.compactMap { $0.botMessage?["direction"]?.string == "out" ? $0.botMessage?["call"]?.string : nil })
        for item in items where !item.isChild {
            if item.call != nil {
                guard BotTimeline.callCard(item, in: chat) != nil else { continue }
                flush()
                rows.append(.notice(item))
                continue
            }
            if item.questionnaire != nil {
                flush()
                rows.append(.question(item))
                continue
            }
            if ChatMessage(item) != nil {
                flush()
                rows.append(.message(item))
                continue
            }
            if item.kind == .tool, told.contains(item.id) { continue }
            switch item.kind {
            case .user:
                if item.isWithdrawnUserInput { continue }
                flush()
                rows.append(OrchestraNotice(item.text) != nil ? .orchestra(item) : .user(item))
            case .assistant:
                if item.displayText.isEmpty && item.status != .running { continue }
                flush()
                rows.append(.assistant(item))
            case .reasoning, .tool:
                work.append(item)
            case .notice:
                flush()
                rows.append(.notice(item))
            default:
                if !item.displayText.isEmpty {
                    flush()
                    rows.append(.notice(item))
                }
            }
        }
        flush()
        return rows
    }
}

/// A step of a work card, as words: its icon, its title, its detail line.
public struct WorkStep: Sendable, Hashable {
    public var symbol: String
    public var title: String
    public var detail: String?

    public init(_ item: TimelineItem) {
        let activity = item.activity
        let kind = activity?.kind ?? ""
        if item.kind == .reasoning {
            symbol = "brain"
            title = item.title.isEmpty ? "Ragionamento" : item.title
            detail = item.text.isEmpty ? nil : String(item.text.prefix(160))
            return
        }
        switch kind {
        case "command":
            symbol = "terminal"
            title = item.title.isEmpty ? "Comando" : item.title
            detail = activity?.command
        case let k where k.hasPrefix("file"):
            symbol = k == "file.read" ? "doc.text" : "pencil.line"
            title = item.title.isEmpty ? (k == "file.read" ? "Lettura" : "Modifica") : item.title
            detail = activity?.files?.map { ($0.path as NSString).lastPathComponent }.joined(separator: ", ")
        case "search", "web.search", "web":
            symbol = "magnifyingglass"
            title = item.title.isEmpty ? "Ricerca" : item.title
            detail = activity?.queries?.joined(separator: " · ")
        case "agent":
            symbol = "person.2"
            title = item.title.isEmpty ? "Agente" : item.title
            detail = activity?.agentStatus
        case "plan", "todo":
            symbol = "checklist"
            title = item.title.isEmpty ? "Piano" : item.title
            detail = nil
        case "approval", "permission":
            symbol = "hand.raised"
            title = item.title.isEmpty ? "Permesso" : item.title
            detail = activity?.decision
        default:
            symbol = "wrench.and.screwdriver"
            title = item.title.isEmpty ? "Strumento" : item.title
            detail = nil
        }
    }
}
