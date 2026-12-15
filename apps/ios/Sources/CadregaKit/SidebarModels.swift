import Foundation

/// A chat saved «Per dopo»: when it was saved, when its reminder («Ricordamelo») comes, and the
/// person's one line on why; moments in ms since the epoch (core-client workspace.rs `Later`).
public struct LaterEntry: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var at: Double
    public var until: Double?
    public var note: String?

    public init(id: String, at: Double, until: Double? = nil, note: String? = nil) {
        self.id = id
        self.at = at
        self.until = until
        self.note = note
    }

    /// The most chats saved, and the longest note in UTF-16 units (`SIDEBAR_LATER`, `SIDEBAR_LATER_NOTE`).
    public static let limit = 500
    public static let noteLimit = 200
    static let latest = 8.64e15

    /// One entry as `laterSchema` reads it, or nil.
    static func read(_ raw: JSONValue) -> LaterEntry? {
        guard let entry = raw.object else { return nil }
        func moment(_ value: JSONValue?) -> Double?? {
            guard let value else { return .some(nil) }
            guard let n = value.number, n.isFinite, (0...latest).contains(n) else { return nil }
            return .some(n)
        }
        guard let id = entry["id"]?.string, (1...64).contains(id.utf16.count),
              let atValue = entry["at"]?.number, atValue.isFinite, (0...latest).contains(atValue),
              let until = moment(entry["until"]) else { return nil }
        var note: String?
        if let raw = entry["note"] {
            guard let text = raw.string, text.utf16.count <= noteLimit else { return nil }
            note = text
        }
        return LaterEntry(id: id, at: atValue, until: until, note: note)
    }

    /// The saves as a document holds them (`saved_later`): unreadable entries out, a chat saved
    /// twice keeps its first (most recent) entry, at most `limit`.
    static func list(_ raw: JSONValue?) -> [LaterEntry] {
        var seen = Set<String>()
        var out: [LaterEntry] = []
        for value in raw?.array ?? [] {
            guard let entry = read(value), seen.insert(entry.id).inserted else { continue }
            out.append(entry)
            if out.count == limit { break }
        }
        return out
    }
}

/// The sidebar's arrangement as the Computer's core holds it (`sidebarStateSchema`): presentation
/// only, never part of a chat. Only what this app reads is typed.
public struct SidebarState: Decodable, Hashable, Sendable {
    public var pinned: [String]
    public var projectOrder: [String]
    public var archived: [String]
    public var pinnedProjects: [String]
    public var hiddenProjects: [String]
    public var later: [LaterEntry]

    public init(pinned: [String] = [], projectOrder: [String] = [], archived: [String] = [], pinnedProjects: [String] = [], hiddenProjects: [String] = [], later: [LaterEntry] = []) {
        self.pinned = pinned
        self.projectOrder = projectOrder
        self.archived = archived
        self.pinnedProjects = pinnedProjects
        self.hiddenProjects = hiddenProjects
        self.later = later
    }

    enum CodingKeys: String, CodingKey { case pinned, projectOrder, archived, pinnedProjects, hiddenProjects, later }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pinned = c.lenient([String].self, .pinned) ?? []
        projectOrder = c.lenient([String].self, .projectOrder) ?? []
        archived = c.lenient([String].self, .archived) ?? []
        pinnedProjects = c.lenient([String].self, .pinnedProjects) ?? []
        hiddenProjects = c.lenient([String].self, .hiddenProjects) ?? []
        later = LaterEntry.list((try? c.decodeIfPresent(JSONValue.self, forKey: .later)) ?? nil)
    }

    public func laterEntry(_ id: String) -> LaterEntry? { later.first { $0.id == id } }
    public func isPinned(_ id: String) -> Bool { pinned.contains(id) }
    public func isArchived(_ id: String) -> Bool { archived.contains(id) }
}

/// `sidebar.get`: the arrangement and the revision that made it (null before the first save).
public struct SidebarSnapshot: Decodable, Sendable {
    public var sidebar: SidebarState
    public var revision: UInt64
    enum CodingKeys: String, CodingKey { case sidebar, revision }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sidebar = (try? c.decode(SidebarState.self, forKey: .sidebar)) ?? SidebarState()
        revision = UInt64(max(0, c.number(.revision) ?? 0))
    }
}

/// One change of the arrangement (crates/sidebar ops.rs `SidebarOp`), the ones a chat's row offers.
public enum SidebarOp: Hashable, Sendable {
    case pin(id: String, pinned: Bool)
    case archive(id: String, archived: Bool)
    case later(id: String, later: Bool, at: Double)
    case remind(id: String, until: Double?, at: Double)
    case laterNote(id: String, note: String)
    case laterTake(id: String, at: Double)
    /// «Fissa progetto»: the folder heads the list until it is unpinned.
    case pinProject(cwd: String, pinned: Bool)

    public var json: JSONValue {
        switch self {
        case .pin(let id, let pinned): ["type": "chat.pin", "id": .string(id), "pinned": .bool(pinned)]
        case .archive(let id, let archived): ["type": "chat.archive", "id": .string(id), "archived": .bool(archived)]
        case .later(let id, let later, let at): ["type": "chat.later", "id": .string(id), "later": .bool(later), "at": .number(at.rounded())]
        case .remind(let id, let until, let at):
            ["type": "chat.remind", "id": .string(id), "until": until.map { .number($0.rounded()) } ?? .null, "at": .number(at.rounded())]
        case .laterNote(let id, let note): ["type": "chat.later.note", "id": .string(id), "note": .string(note)]
        case .laterTake(let id, let at): ["type": "chat.later.take", "id": .string(id), "at": .number(at.rounded())]
        case .pinProject(let cwd, let pinned): ["type": "project.pin", "cwd": .string(cwd), "pinned": .bool(pinned)]
        }
    }

    /// A pin or an archive: the one form wire 4 lets a window on another Mac send alone.
    public var isFlag: Bool {
        switch self {
        case .pin, .archive: true
        default: false
        }
    }
}

extension SidebarState {
    /// The op applied here as the core's reducer applies it (ops.rs `apply`), for the row to move at
    /// once; the core's `sidebar` push then says what it really holds. Answers whether it changed.
    @discardableResult
    public mutating func apply(_ op: SidebarOp) -> Bool {
        func toggle(_ list: inout [String], _ id: String, _ on: Bool) -> Bool {
            guard list.contains(id) != on else { return false }
            if on { list.insert(id, at: 0) } else { list.removeAll { $0 == id } }
            return true
        }
        switch op {
        case .pin(let id, let pinned):
            if pinned, archived.contains(id) { return false }
            return toggle(&self.pinned, id, pinned)
        case .archive(let id, let isArchived):
            let changed = toggle(&archived, id, isArchived)
            if changed, isArchived {
                pinned.removeAll { $0 == id }
                later.removeAll { $0.id == id }
            }
            return changed
        case .later(let id, let on, let at):
            switch (laterEntry(id) != nil, on) {
            case (false, true):
                guard !archived.contains(id), later.count < LaterEntry.limit else { return false }
                later.insert(LaterEntry(id: id, at: at), at: 0)
                return true
            case (true, false):
                later.removeAll { $0.id == id }
                return true
            default:
                return false
            }
        case .remind(let id, let until, let at):
            if let index = later.firstIndex(where: { $0.id == id }) {
                let changed = later[index].until != until
                later[index].until = until
                return changed
            }
            guard !archived.contains(id), later.count < LaterEntry.limit else { return false }
            later.insert(LaterEntry(id: id, at: at, until: until), at: 0)
            return true
        case .laterNote(let id, let note):
            guard let index = later.firstIndex(where: { $0.id == id }) else { return false }
            let line = note.trimmingCharacters(in: .whitespacesAndNewlines)
            let value = line.isEmpty ? nil : line
            let changed = later[index].note != value
            later[index].note = value
            return changed
        case .laterTake(let id, let at):
            guard let until = laterEntry(id)?.until, until <= at else { return false }
            later.removeAll { $0.id == id }
            return true
        case .pinProject(let cwd, let pinned):
            return toggle(&pinnedProjects, cwd, pinned)
        }
    }
}
