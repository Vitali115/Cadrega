import Foundation

// The Bot tab's list: every connected Mac's Bots (and the groups between Bots), never an ordinary
// chat. Pure functions of what each Computer published, so the rules are tested without a view.

/// What a Bot is doing, as its row says it.
public enum BotStatus: String, CaseIterable, Sendable, Hashable {
    /// Waiting for the person: an approval or a question.
    case attention
    /// A turn is under way.
    case running
    case ready

    public var label: String {
        switch self {
        case .attention: "Richiede input"
        case .running: "In corso"
        case .ready: "Pronto"
        }
    }

    var rank: Int {
        switch self {
        case .attention: 0
        case .running: 1
        case .ready: 2
        }
    }
}

/// One Computer's part of the Bot tab.
public struct ComputerBots: Sendable {
    public var computerID: String
    public var computerName: String
    public var conversations: [Conversation]
    public var pulses: [String: BotPulse]
    public var approvals: [Approval]
    /// The chats the person archived on that Mac: out of the list.
    public var archived: Set<String>
    /// Sidebar pins on that Mac, newest first (`sidebar.pinned`): pinned Bots appear as tiles.
    public var pinned: [String]

    public init(computerID: String, computerName: String, conversations: [Conversation], pulses: [String: BotPulse] = [:], approvals: [Approval] = [], archived: Set<String> = [], pinned: [String] = []) {
        self.computerID = computerID
        self.computerName = computerName
        self.conversations = conversations
        self.pulses = pulses
        self.approvals = approvals
        self.archived = archived
        self.pinned = pinned
    }
}

/// A Bot's row.
public struct BotEntry: Identifiable, Hashable, Sendable {
    public var computerID: String
    public var computerName: String
    public var conversation: Conversation
    public var pulse: BotPulse?
    public var status: BotStatus
    public var pinned: Bool = false

    public var id: String { "\(computerID)/\(conversation.id)" }
    public var ref: ChatRef { ChatRef(computerID: computerID, conversationID: conversation.id) }
    /// A group chat between Bots, which runs no model of its own.
    public var isGroup: Bool { conversation.isGroup }

    /// The Bot's name: its profile's, else its chat's title.
    public var name: String {
        if let name = conversation.bot?.name.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty { return name }
        return conversation.title.isEmpty ? (isGroup ? "Gruppo" : "Bot") : conversation.title
    }

    /// Its role, short: the profile's label, else the first line of its description.
    public var role: String {
        guard let bot = conversation.bot else { return "" }
        let label = bot.label.trimmingCharacters(in: .whitespacesAndNewlines)
        if !label.isEmpty { return label }
        return bot.description.split(whereSeparator: \.isNewline).first.map { String($0).trimmingCharacters(in: .whitespaces) } ?? ""
    }

    /// One or two letters for its badge.
    public var monogram: String {
        let words = name.split(whereSeparator: { $0.isWhitespace || $0 == "-" || $0 == "_" }).filter { $0.first?.isLetter == true || $0.first?.isNumber == true }
        let letters = words.prefix(2).compactMap(\.first)
        return letters.isEmpty ? "B" : String(letters).uppercased()
    }

    /// What the row says under the name: what it does now, else what it last said, else its role.
    public var snippet: String {
        if let doing = BotLists.doing(pulse), status != .ready { return doing }
        if status == .attention { return "Aspetta la tua risposta" }
        if let said = conversation.preview?.text.trimmingCharacters(in: .whitespacesAndNewlines), !said.isEmpty { return said }
        if status == .running { return "Al lavoro…" }
        return role
    }

    /// When it last did something, in JavaScript's milliseconds.
    public var lastActivity: Double {
        max(conversation.preview?.at ?? 0, conversation.turnEndedAt ?? 0, pulse?.at ?? 0, conversation.updatedAt)
    }

    /// A message of its the person has not seen.
    public var unseen: Bool { conversation.unseen }
}

public enum BotLists {
    /// A Bot's state: Richiede input while an approval or a question waits, In corso while a turn
    /// runs or its pulse says so, else Pronto.
    public static func status(_ chat: Conversation, pulse: BotPulse?, waiting: Bool) -> BotStatus {
        if chat.state == .approval || waiting || pulse?.doing == "approval" || !chat.orchestraAsks.isEmpty { return .attention }
        if chat.runID != nil || chat.state == .running || chat.state == .cancelling { return .running }
        if let doing = pulse?.doing, !doing.isEmpty, doing != "idle" { return .running }
        return .ready
    }

    /// What a pulse says the Bot is doing, in words; nil when idle or unknown.
    public static func doing(_ pulse: BotPulse?) -> String? {
        guard let pulse else { return nil }
        switch pulse.doing {
        case "reasoning": return "Sta pensando…"
        case "writing": return "Sta scrivendo…"
        case "tool": return pulse.tool.flatMap { $0.isEmpty ? nil : "Usa \($0)…" } ?? "Usa uno strumento…"
        case "agents": return "Coordina altri agenti…"
        case "approval": return "Aspetta la tua approvazione"
        default: return nil
        }
    }

    /// Whether a chat belongs to the Bot tab: a Bot not deleted, or a group between Bots. Never an
    /// ordinary chat, and never a chat an agent started under another.
    public static func isBot(_ chat: Conversation) -> Bool {
        guard chat.botDeletedAt == nil, !chat.isHiddenStarted else { return false }
        return chat.bot != nil || chat.isGroup
    }

    /// Every Bot of the Computers given (of one when `computerID` is set), those that wait first,
    /// then those at work, then the others by their last activity.
    public static func entries(_ computers: [ComputerBots], on computerID: String? = nil) -> [BotEntry] {
        var out: [BotEntry] = []
        for computer in computers where computerID == nil || computer.computerID == computerID {
            let waiting = Set(computer.approvals.map(\.conversationID))
            for chat in computer.conversations where isBot(chat) && !computer.archived.contains(chat.id) {
                let pulse = computer.pulses[chat.id]
                let pinnedSet = Set(computer.pinned)
                out.append(BotEntry(computerID: computer.computerID, computerName: computer.computerName, conversation: chat, pulse: pulse,
                                    status: status(chat, pulse: pulse, waiting: waiting.contains(chat.id)),
                                    pinned: pinnedSet.contains(chat.id)))
            }
        }
        return out.sorted { a, b in
            if a.status.rank != b.status.rank { return a.status.rank < b.status.rank }
            if a.lastActivity != b.lastActivity { return a.lastActivity > b.lastActivity }
            return a.id < b.id
        }
    }

    /// The entries whose name, role, last words or Mac contain every word of `query`.
    public static func search(_ entries: [BotEntry], query: String) -> [BotEntry] {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        guard !words.isEmpty else { return entries }
        return entries.filter { entry in
            let hay = [entry.name, entry.role, entry.conversation.bot?.description ?? "", entry.conversation.preview?.text ?? "", entry.computerName].joined(separator: "\n").lowercased()
            return words.allSatisfy { hay.contains($0) }
        }
    }

    /// How many Bots are in each state, for the header.
    public static func counts(_ entries: [BotEntry]) -> [BotStatus: Int] {
        Dictionary(entries.map { ($0.status, 1) }, uniquingKeysWith: +)
    }

    /// Bots split into pinned tiles and unpinned rows, matching Desktop's `orderedBots` (`botOrder.ts`):
    /// pinned tiles keep their pin order oldest-first so a new pin joins at the end without shifting earlier tiles;
    /// unpinned rows follow attention, running, then most recent activity.
    public static func sidebar(_ computers: [ComputerBots], on computerID: String? = nil) -> BotSidebarSplit {
        var tiles: [BotEntry] = []
        var rows: [BotEntry] = []
        for computer in computers where computerID == nil || computer.computerID == computerID {
            let waiting = Set(computer.approvals.map(\.conversationID))
            let pinnedSet = Set(computer.pinned)
            let eligible = computer.conversations.filter { isBot($0) && !computer.archived.contains($0.id) }
            let byID = Dictionary(uniqueKeysWithValues: eligible.map { ($0.id, $0) })
            for id in computer.pinned.reversed() {
                guard let chat = byID[id] else { continue }
                let pulse = computer.pulses[chat.id]
                tiles.append(BotEntry(computerID: computer.computerID, computerName: computer.computerName, conversation: chat, pulse: pulse,
                                      status: status(chat, pulse: pulse, waiting: waiting.contains(chat.id)), pinned: true))
            }
            for chat in eligible where !pinnedSet.contains(chat.id) {
                let pulse = computer.pulses[chat.id]
                rows.append(BotEntry(computerID: computer.computerID, computerName: computer.computerName, conversation: chat, pulse: pulse,
                                     status: status(chat, pulse: pulse, waiting: waiting.contains(chat.id)), pinned: false))
            }
        }
        rows.sort { a, b in
            if a.status.rank != b.status.rank { return a.status.rank < b.status.rank }
            if a.lastActivity != b.lastActivity { return a.lastActivity > b.lastActivity }
            return a.id < b.id
        }
        return BotSidebarSplit(tiles: tiles, rows: rows)
    }
}

/// Home/sidebar split of Bots: pinned avatar tiles on top, remaining Bots as compact rows underneath.
public struct BotSidebarSplit: Hashable, Sendable {
    public var tiles: [BotEntry]
    public var rows: [BotEntry]
    public var isEmpty: Bool { tiles.isEmpty && rows.isEmpty }

    public init(tiles: [BotEntry] = [], rows: [BotEntry] = []) {
        self.tiles = tiles
        self.rows = rows
    }
}

extension Computer {
    /// Its part of the Bot tab.
    public var botSource: ComputerBots {
        ComputerBots(computerID: id, computerName: name, conversations: conversations, pulses: pulses, approvals: approvals, archived: Set(sidebar.archived), pinned: sidebar.pinned)
    }
}
