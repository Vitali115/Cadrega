import Foundation

// Spazio's pages (docs/spazio.md, packages/contracts/src/spazio.ts): documents made of blocks,
// written by the person and by any agent alike. `spazio.list` answers summaries, `spazio.get` a
// page with its blocks, `spazio.create` and `spazio.edit` the page as it now is. An edit is a list
// of ops applied block by block, so two writers who touch different blocks never overwrite each other.

/// A block's kind, kept as the core names it; one this app does not know is drawn as text.
public struct SpazioBlockType: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(from decoder: Decoder) throws { rawValue = (try? decoder.singleValueContainer().decode(String.self)) ?? "text" }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }

    public static let text = SpazioBlockType(rawValue: "text")
    public static let h1 = SpazioBlockType(rawValue: "h1")
    public static let h2 = SpazioBlockType(rawValue: "h2")
    public static let h3 = SpazioBlockType(rawValue: "h3")
    public static let bullet = SpazioBlockType(rawValue: "bullet")
    public static let numbered = SpazioBlockType(rawValue: "numbered")
    public static let todo = SpazioBlockType(rawValue: "todo")
    public static let quote = SpazioBlockType(rawValue: "quote")
    /// `:::evidenza`.
    public static let highlight = SpazioBlockType(rawValue: "highlight")
    public static let code = SpazioBlockType(rawValue: "code")
    public static let divider = SpazioBlockType(rawValue: "divider")
    /// `:::istruzioni`: what agents should know when they work on the page.
    public static let instructions = SpazioBlockType(rawValue: "instructions")
    /// `:::prompt`: a request a reader runs in a chat.
    public static let prompt = SpazioBlockType(rawValue: "prompt")
    public static let subpage = SpazioBlockType(rawValue: "subpage")
    public static let link = SpazioBlockType(rawValue: "link")
    public static let table = SpazioBlockType(rawValue: "table")
    public static let image = SpazioBlockType(rawValue: "image")
    public static let file = SpazioBlockType(rawValue: "file")

    /// 1…6 for a heading, nil otherwise.
    public var headingLevel: Int? {
        guard rawValue.count == 2, rawValue.hasPrefix("h"), let level = Int(rawValue.dropFirst()), (1...6).contains(level) else { return nil }
        return level
    }

    public static func heading(_ level: Int) -> SpazioBlockType { SpazioBlockType(rawValue: "h\(min(max(level, 1), 6))") }
    public var isList: Bool { self == .bullet || self == .numbered || self == .todo }
}

/// A photo of an Immagine block: an attachment, or an output of Immagini; both are read by their id.
public struct SpazioImageRef: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var kind: String
    public var name: String?
    public var width: Double?
    public var height: Double?
}

/// A File block's attachment.
public struct SpazioFileRef: Codable, Hashable, Sendable {
    public var byteCount: Int64 { Int64(exactly: size.rounded(.towardZero)) ?? 0 }
    public var id: String
    public var name: String
    public var size: Double
    public var type: String?
}

public struct SpazioBlock: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var type: SpazioBlockType
    public var text: String
    /// An Elenco di controllo's tick.
    public var checked: Bool
    public var language: String?
    /// A Sottopagina or a link: the page it points to.
    public var pageID: String?
    /// A Tabella: rows of cells, the first its header.
    public var rows: [[String]]
    public var images: [SpazioImageRef]
    public var file: SpazioFileRef?
    /// An Immagine still being made in Immagini.
    public var generating: Bool
    /// Written by an agent rather than the person.
    public var byAgent: Bool

    enum CodingKeys: String, CodingKey { case id, type, text, checked, language, pageId, rows, images, file, generationId, by }

    public init(id: String, type: SpazioBlockType, text: String = "", checked: Bool = false, language: String? = nil, pageID: String? = nil, rows: [[String]] = [], images: [SpazioImageRef] = [], file: SpazioFileRef? = nil) {
        self.id = id
        self.type = type
        self.text = text
        self.checked = checked
        self.language = language
        self.pageID = pageID
        self.rows = rows
        self.images = images
        self.file = file
        generating = false
        byAgent = false
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        type = c.lenient(SpazioBlockType.self, .type) ?? .text
        text = c.lenient(String.self, .text) ?? ""
        checked = c.lenient(Bool.self, .checked) ?? false
        language = c.lenient(String.self, .language).flatMap { $0.isEmpty ? nil : $0 }
        pageID = c.lenient(String.self, .pageId)
        rows = c.lenient([[String]].self, .rows) ?? []
        images = c.lossy(SpazioImageRef.self, .images)
        file = c.lenient(SpazioFileRef.self, .file)
        generating = !(c.lenient(String.self, .generationId) ?? "").isEmpty
        byAgent = c.lenient(JSONValue.self, .by)?["kind"]?.string == "agent"
    }
}

/// A page with its blocks (`spazio.get`, and what `spazio.create` and `spazio.edit` answer).
public struct SpazioPage: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var icon: String?
    public var blocks: [SpazioBlock]
    public var createdAt: Double
    public var updatedAt: Double
    public var pinned: Bool
    public var project: String?
    public var tags: [String]
    /// One of the page colours by name ("brown", "red", … "magenta"), or nil: neutral.
    public var color: String?
    public var conversationID: String?
    public var parentID: String?
    public var revision: Int
    public var updatedByAgent: Bool

    enum CodingKeys: String, CodingKey { case id, title, icon, blocks, createdAt, updatedAt, pinned, project, tags, color, conversationId, parentId, revision, updatedBy }

    public init(id: String, title: String, blocks: [SpazioBlock], updatedAt: Double = 0, project: String? = nil, tags: [String] = [], color: String? = nil, pinned: Bool = false, revision: Int = 0) {
        self.id = id
        self.title = title
        self.blocks = blocks
        createdAt = updatedAt
        self.updatedAt = updatedAt
        self.pinned = pinned
        self.project = project
        self.tags = tags
        self.color = color
        self.revision = revision
        updatedByAgent = false
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = c.lenient(String.self, .title) ?? ""
        icon = c.lenient(String.self, .icon)
        blocks = c.lossy(SpazioBlock.self, .blocks)
        createdAt = c.number(.createdAt) ?? 0
        updatedAt = c.number(.updatedAt) ?? 0
        pinned = c.lenient(Bool.self, .pinned) ?? false
        project = c.lenient(String.self, .project).flatMap { $0.isEmpty ? nil : $0 }
        tags = c.lenient([String].self, .tags) ?? []
        color = c.lenient(String.self, .color)
        conversationID = c.lenient(String.self, .conversationId)
        parentID = c.lenient(String.self, .parentId)
        revision = Int(c.number(.revision) ?? 0)
        updatedByAgent = c.lenient(JSONValue.self, .updatedBy)?["kind"]?.string == "agent"
    }

    public var displayTitle: String { title.isEmpty ? "Senza titolo" : title }
    public var projectName: String? { project.map { ($0 as NSString).lastPathComponent } }

    /// Its checklists: how many items are ticked, of how many.
    public var todoProgress: (done: Int, total: Int) {
        let todos = blocks.filter { $0.type == .todo }
        return (todos.filter(\.checked).count, todos.count)
    }

    /// The page as lists show it.
    public var summary: SpazioPageSummary {
        SpazioPageSummary(id: id, title: title, icon: icon, updatedAt: updatedAt, pinned: pinned, project: project, tags: tags, color: color, conversationID: conversationID,
                          parentID: parentID, revision: revision, blockCount: blocks.count, updatedByAgent: updatedByAgent,
                          preview: blocks.prefix(4).map { SpazioPreviewLine(type: $0.type, text: String($0.text.prefix(200)), checked: $0.type == .todo ? $0.checked : nil) })
    }
}

/// One of a page's opening blocks, for its card.
public struct SpazioPreviewLine: Decodable, Hashable, Sendable {
    public var type: SpazioBlockType
    public var text: String
    public var checked: Bool?
    enum CodingKeys: String, CodingKey { case type, text, checked }
    public init(type: SpazioBlockType, text: String, checked: Bool? = nil) {
        self.type = type
        self.text = text
        self.checked = checked
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = c.lenient(SpazioBlockType.self, .type) ?? .text
        text = c.lenient(String.self, .text) ?? ""
        checked = c.lenient(Bool.self, .checked)
    }
}

/// A page of Spazio, as the lists show it (contracts/spazio.ts `SpazioPageSummary`).
public struct SpazioPageSummary: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var icon: String?
    public var updatedAt: Double
    public var pinned: Bool
    public var project: String?
    public var tags: [String]
    public var color: String?
    public var conversationID: String?
    /// The page it sits in, for a Sottopagina.
    public var parentID: String?
    public var revision: Int
    public var blockCount: Int
    public var updatedByAgent: Bool
    public var preview: [SpazioPreviewLine]

    enum CodingKeys: String, CodingKey { case id, title, icon, updatedAt, pinned, project, tags, color, conversationId, parentId, revision, blocks, updatedBy, preview }

    public init(id: String, title: String, icon: String? = nil, updatedAt: Double, pinned: Bool = false, project: String? = nil, tags: [String] = [], color: String? = nil, conversationID: String? = nil,
                parentID: String? = nil, revision: Int = 0, blockCount: Int = 0, updatedByAgent: Bool = false, preview: [SpazioPreviewLine] = []) {
        self.id = id
        self.title = title
        self.icon = icon
        self.updatedAt = updatedAt
        self.pinned = pinned
        self.project = project
        self.tags = tags
        self.color = color
        self.conversationID = conversationID
        self.parentID = parentID
        self.revision = revision
        self.blockCount = blockCount
        self.updatedByAgent = updatedByAgent
        self.preview = preview
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = c.lenient(String.self, .title) ?? ""
        icon = c.lenient(String.self, .icon)
        updatedAt = c.number(.updatedAt) ?? 0
        pinned = c.lenient(Bool.self, .pinned) ?? false
        project = c.lenient(String.self, .project).flatMap { $0.isEmpty ? nil : $0 }
        tags = c.lenient([String].self, .tags) ?? []
        color = c.lenient(String.self, .color)
        conversationID = c.lenient(String.self, .conversationId)
        parentID = c.lenient(String.self, .parentId)
        revision = Int(c.number(.revision) ?? 0)
        blockCount = Int(c.number(.blocks) ?? 0)
        updatedByAgent = c.lenient(JSONValue.self, .updatedBy)?["kind"]?.string == "agent"
        preview = c.lossy(SpazioPreviewLine.self, .preview)
    }

    public var displayTitle: String { title.isEmpty ? "Senza titolo" : title }
    public var projectName: String? { project.map { ($0 as NSString).lastPathComponent } }
    /// Its opening lines, in one, for a card.
    public var previewText: String {
        preview.map(\.text).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.prefix(3).joined(separator: " · ")
    }
}

/// A block as an edit gives it (`spazioBlockInputSchema`): the core gives it its id.
public struct SpazioBlockInput: Hashable, Sendable {
    public var type: SpazioBlockType
    public var text: String
    public var checked: Bool?
    public var language: String?
    public var pageID: String?
    public var rows: [[String]]?

    public init(type: SpazioBlockType = .text, text: String = "", checked: Bool? = nil, language: String? = nil, pageID: String? = nil, rows: [[String]]? = nil) {
        self.type = type
        self.text = text
        self.checked = checked
        self.language = language
        self.pageID = pageID
        self.rows = rows
    }

    public var json: JSONValue {
        var object: [String: JSONValue] = ["type": .string(type.rawValue), "text": .string(text)]
        if let checked { object["checked"] = .bool(checked) }
        if let language, !language.isEmpty { object["language"] = .string(language) }
        if let pageID { object["pageId"] = .string(pageID) }
        if let rows { object["rows"] = .array(rows.map { .array($0.map { .string($0) }) }) }
        return .object(object)
    }
}

/// One change to a page (`spazioOpSchema`), in the forms this app sends.
public enum SpazioOp: Hashable, Sendable {
    /// New blocks after the block `after`; nil puts them first, "end" last.
    case insert(after: String?, blocks: [SpazioBlockInput])
    case update(id: String, text: String? = nil, checked: Bool? = nil, type: SpazioBlockType? = nil)
    case delete(id: String)
    case title(String)
    case tags([String])
    /// The page's colour by name; nil: neutral.
    case color(String?)

    public static let end = "end"

    public var json: JSONValue {
        switch self {
        case .insert(let after, let blocks):
            var object: [String: JSONValue] = ["op": "insert", "blocks": .array(blocks.map(\.json))]
            if let after { object["after"] = .string(after) }
            return .object(object)
        case .update(let id, let text, let checked, let type):
            var object: [String: JSONValue] = ["op": "update", "id": .string(id)]
            if let text { object["text"] = .string(text) }
            if let checked { object["checked"] = .bool(checked) }
            if let type { object["type"] = .string(type.rawValue) }
            return .object(object)
        case .delete(let id):
            return ["op": "delete", "id": .string(id)]
        case .title(let title):
            return ["op": "title", "title": .string(title)]
        case .tags(let tags):
            return ["op": "tags", "tags": .array(tags.map { .string($0) })]
        case .color(let color):
            return ["op": "color", "color": color.map { .string($0) } ?? .null]
        }
    }
}

extension SpazioPage {
    /// The page with an op applied here, before the core answers: a tick, a text, a block gone, the
    /// title, the tags, the colour. An insert waits for the core, which gives the new blocks their ids.
    public func applying(_ op: SpazioOp) -> SpazioPage {
        var page = self
        switch op {
        case .insert:
            break
        case .update(let id, let text, let checked, let type):
            guard let at = page.blocks.firstIndex(where: { $0.id == id }) else { break }
            if let type { page.blocks[at].type = type }
            if let text { page.blocks[at].text = text }
            // The core keeps a tick only on an Elenco di controllo (core/src/spazio.ts).
            if let checked, page.blocks[at].type == .todo { page.blocks[at].checked = checked }
        case .delete(let id):
            page.blocks.removeAll { $0.id == id }
        case .title(let title):
            page.title = title
        case .tags(let tags):
            page.tags = tags
        case .color(let color):
            page.color = color
        }
        return page
    }
}

/// A block as the reader draws it: with its number when it is of a numbered list.
public struct SpazioRow: Identifiable, Hashable, Sendable {
    public var block: SpazioBlock
    /// 1, 2, 3… within a run of numbered blocks.
    public var ordinal: Int?
    /// The first block of a run of list items, or no list item: it gets the space of a paragraph above.
    public var startsGroup: Bool
    public var id: String { block.id }
}

public enum SpazioDocument {
    /// The blocks as rows: numbered lists counted, list items kept close to each other.
    public static func rows(_ blocks: [SpazioBlock]) -> [SpazioRow] {
        var out: [SpazioRow] = []
        var number = 0
        var previous: SpazioBlockType?
        for block in blocks {
            number = block.type == .numbered ? number + 1 : 0
            let close = block.type.isList && previous?.isList == true
            out.append(SpazioRow(block: block, ordinal: block.type == .numbered ? number : nil, startsGroup: !close))
            previous = block.type
        }
        return out
    }

    static let fences: [String: SpazioBlockType] = ["istruzioni": .instructions, "instructions": .instructions, "prompt": .prompt, "evidenza": .highlight, "highlight": .highlight]

    /// Markdown into blocks, as contracts/spazio.ts `markdownToBlocks` reads it: headings, lists,
    /// ticks, quotes, code, rules, tables, page links and the fenced blocks (`:::istruzioni`,
    /// `:::prompt`, `:::evidenza`); every other paragraph is a Testo block.
    public static func blocks(fromMarkdown markdown: String) -> [SpazioBlockInput] {
        let lines = markdown.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n")
        var blocks: [SpazioBlockInput] = []
        var paragraph: [String] = []
        func flush() {
            if !paragraph.isEmpty { blocks.append(SpazioBlockInput(type: .text, text: paragraph.joined(separator: "\n"))) }
            paragraph = []
        }
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            defer { i += 1 }
            if trimmed.isEmpty { flush(); continue }
            if let fence = trimmed.wholeMatch(of: #/```\s*([\w+#.\-]*)\s*/#) {
                flush()
                var body: [String] = []
                while i + 1 < lines.count {
                    i += 1
                    if lines[i].trimmingCharacters(in: .whitespaces).wholeMatch(of: #/```\s*/#) != nil { break }
                    body.append(lines[i])
                }
                blocks.append(SpazioBlockInput(type: .code, text: body.joined(separator: "\n"), language: fence.1.isEmpty ? nil : String(fence.1)))
                continue
            }
            if let custom = trimmed.wholeMatch(of: #/:::\s*([A-Za-zà-ù]+)\s*/#), let type = fences[custom.1.lowercased()] {
                flush()
                var body: [String] = []
                while i + 1 < lines.count {
                    i += 1
                    if lines[i].trimmingCharacters(in: .whitespaces) == ":::" { break }
                    body.append(lines[i])
                }
                blocks.append(SpazioBlockInput(type: type, text: body.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)))
                continue
            }
            if let heading = trimmed.wholeMatch(of: #/(#{1,6})\s+(.*)/#) {
                flush()
                blocks.append(SpazioBlockInput(type: .heading(heading.1.count), text: heading.2.trimmingCharacters(in: .whitespaces)))
                continue
            }
            if trimmed.wholeMatch(of: #/(-{3,}|\*{3,}|_{3,})/#) != nil {
                flush()
                blocks.append(SpazioBlockInput(type: .divider))
                continue
            }
            if let todo = trimmed.wholeMatch(of: #/[-*+]\s+\[([ xX])\]\s*(.*)/#) {
                flush()
                blocks.append(SpazioBlockInput(type: .todo, text: String(todo.2), checked: todo.1 != " "))
                continue
            }
            if let bullet = trimmed.wholeMatch(of: #/[-*+](?:\s+(.*))?/#) {
                flush()
                blocks.append(SpazioBlockInput(type: .bullet, text: bullet.1.map(String.init) ?? ""))
                continue
            }
            if let numbered = trimmed.wholeMatch(of: #/\d+[.)](?:\s+(.*))?/#) {
                flush()
                blocks.append(SpazioBlockInput(type: .numbered, text: numbered.1.map(String.init) ?? ""))
                continue
            }
            if trimmed.hasPrefix(">") {
                flush()
                func unquote(_ text: String) -> String {
                    var body = text.dropFirst()
                    if body.first?.isWhitespace == true { body = body.dropFirst() }
                    return String(body)
                }
                var body = [unquote(trimmed)]
                while i + 1 < lines.count, lines[i + 1].trimmingCharacters(in: .whitespaces).hasPrefix(">") {
                    i += 1
                    body.append(unquote(lines[i].trimmingCharacters(in: .whitespaces)))
                }
                blocks.append(SpazioBlockInput(type: .quote, text: body.joined(separator: "\n")))
                continue
            }
            if let link = trimmed.wholeMatch(of: #/\[([^\]]*)\]\(spazio:page\/([A-Za-z0-9_\-]+)\)/#) {
                flush()
                blocks.append(SpazioBlockInput(type: .link, text: String(link.1), pageID: String(link.2)))
                continue
            }
            if trimmed.hasPrefix("|"), i + 1 < lines.count, lines[i + 1].trimmingCharacters(in: .whitespaces).prefixMatch(of: #/\|?\s*:?-{3,}/#) != nil {
                flush()
                var rows = [cells(trimmed)]
                i += 1
                while i + 1 < lines.count, lines[i + 1].trimmingCharacters(in: .whitespaces).hasPrefix("|") {
                    i += 1
                    rows.append(cells(lines[i]))
                }
                blocks.append(SpazioBlockInput(type: .table, rows: rows.prefix(50).map { Array($0.prefix(20)) }))
                continue
            }
            paragraph.append(line)
        }
        flush()
        return blocks
    }

    /// A table row's cells; `\|` is a bar inside a cell.
    static func cells(_ line: String) -> [String] {
        var body = Substring(line.trimmingCharacters(in: .whitespaces))
        if body.hasPrefix("|") { body = body.dropFirst() }
        if body.hasSuffix("|"), !body.hasSuffix("\\|") { body = body.dropLast() }
        var out: [String] = []
        var cell = ""
        var escaped = false
        for character in body {
            if escaped {
                if character == "|" { cell.append("|") } else { cell.append("\\"); cell.append(character) }
                escaped = false
            } else if character == "\\" {
                escaped = true
            } else if character == "|" {
                out.append(cell.trimmingCharacters(in: .whitespaces))
                cell = ""
            } else {
                cell.append(character)
            }
        }
        if escaped { cell.append("\\") }
        out.append(cell.trimmingCharacters(in: .whitespaces))
        return out
    }

    /// A page's blocks as Markdown (`blocksToMarkdown`): what «Copia come Markdown» gives.
    public static func markdown(_ blocks: [SpazioBlock], titles: (String) -> String? = { _ in nil }) -> String {
        var out: [String] = []
        var number = 0
        for (index, block) in blocks.enumerated() {
            number = block.type == .numbered ? number + 1 : 0
            let previous = index > 0 ? blocks[index - 1] : nil
            if index > 0, !(block.type.isList && previous?.type.isList == true) { out.append("") }
            if let level = block.type.headingLevel {
                out.append("\(String(repeating: "#", count: level)) \(block.text)")
                continue
            }
            switch block.type {
            case .bullet: out.append("- \(block.text)")
            case .numbered: out.append("\(number). \(block.text)")
            case .todo: out.append("- [\(block.checked ? "x" : " ")] \(block.text)")
            case .quote: out.append(block.text.components(separatedBy: "\n").map { "> \($0)" }.joined(separator: "\n"))
            case .code: out.append(contentsOf: ["```" + (block.language ?? ""), block.text, "```"])
            case .divider: out.append("---")
            case .highlight: out.append(contentsOf: [":::evidenza", block.text, ":::"])
            case .instructions: out.append(contentsOf: [":::istruzioni", block.text, ":::"])
            case .prompt: out.append(contentsOf: [":::prompt", block.text, ":::"])
            case .subpage, .link:
                let title = block.pageID.flatMap(titles) ?? (block.text.isEmpty ? "Pagina senza titolo" : block.text)
                out.append("[\(title)](spazio:page/\(block.pageID ?? ""))")
            case .table:
                let rows = block.rows.isEmpty ? [[""]] : block.rows
                let width = rows.map(\.count).max() ?? 1
                func line(_ row: [String]) -> String {
                    "| " + (0..<width).map { $0 < row.count ? row[$0].replacingOccurrences(of: "|", with: "\\|") : "" }.joined(separator: " | ") + " |"
                }
                out.append(line(rows[0]))
                out.append("| " + Array(repeating: "---", count: width).joined(separator: " | ") + " |")
                out.append(contentsOf: rows.dropFirst().map(line))
            case .image:
                let caption = block.text.replacingOccurrences(of: "[", with: " ").replacingOccurrences(of: "]", with: " ").replacingOccurrences(of: "\n", with: " ")
                let photos = block.images.map { "![\(caption)](cadrega:\($0.kind)/\($0.id))" }.joined(separator: " ")
                out.append(photos.isEmpty ? "![](cadrega:attachment/)" : photos)
            case .file:
                if let file = block.file {
                    let type = (file.type ?? "").addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
                    out.append("[\(file.name.replacingOccurrences(of: "[", with: "").replacingOccurrences(of: "]", with: ""))](cadrega:file/\(file.id)?size=\(file.byteCount)&type=\(type))")
                } else {
                    out.append(block.text)
                }
            default: out.append(block.text)
            }
        }
        return out.joined(separator: "\n")
    }

    /// Whether a page matches every word of a search: its title, tags, project and opening lines.
    public static func matches(_ page: SpazioPageSummary, words: [String]) -> Bool {
        let hay = ([page.title, page.projectName ?? "", page.previewText] + page.tags).joined(separator: "\n").lowercased()
        return words.allSatisfy { hay.contains($0) }
    }
}
