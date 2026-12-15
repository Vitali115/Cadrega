import Foundation

// Canvases, the widgets chats showed, and media, as the core answers them: `canvas.list` and
// `canvas.get` (packages/contracts/src/canvas.ts), `widgets.list` (widgets.ts, visual.ts),
// `media.list` (activity.ts `ChatMedia`) and `imagine.list` (imagine.ts). Their bytes are read over
// HTTP from the same core: `/canvas/<id>/assets/<board>`, `/widgets/<sha256>.html`,
// `/widgets/posters/<file>`, `/attachments/<id>` and its `/thumb`.

/// A canvas artifact, as `canvas.list` summarises it.
public struct CanvasSummary: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var updatedAt: Double
    public var pinned: Bool
    /// How many pages, boards and notes it holds.
    public var pages: Int
    public var boards: Int
    public var notes: Int
    public var revision: Int
    enum CodingKeys: String, CodingKey { case id, title, updatedAt, pinned, boards, pages, notes, revision }

    public init(id: String, title: String, updatedAt: Double, pinned: Bool = false, pages: Int = 1, boards: Int = 0, notes: Int = 0, revision: Int = 0) {
        self.id = id
        self.title = title
        self.updatedAt = updatedAt
        self.pinned = pinned
        self.pages = pages
        self.boards = boards
        self.notes = notes
        self.revision = revision
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = c.lenient(String.self, .title) ?? ""
        updatedAt = c.number(.updatedAt) ?? 0
        pinned = c.lenient(Bool.self, .pinned) ?? false
        pages = Int(c.number(.pages) ?? 0)
        boards = Int(c.number(.boards) ?? 0)
        notes = Int(c.number(.notes) ?? 0)
        revision = Int(c.number(.revision) ?? 0)
    }

    public var displayTitle: String { title.isEmpty || title == "Untitled" ? "Canvas senza titolo" : title }
}

public struct CanvasPageInfo: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
}

/// An artboard of a canvas. Its id is its key in `boards` and its source's file name: the
/// extension says whether it is an HTML page or an image (`canvasAssetType`).
public struct CanvasBoardInfo: Hashable, Sendable, Identifiable {
    public enum Kind: String, Sendable { case html, image, unknown }

    public var id: String
    public var title: String?
    public var pageID: String
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    public var kind: Kind
    /// A white artboard with no source yet.
    public var blank: Bool
    /// Its source as it now is, when the core has one on disk.
    public var sha256: String?
    public var hasSource: Bool

    /// What its tab says: its title, else its file name without the extension.
    public var name: String {
        if let title, !title.trimmingCharacters(in: .whitespaces).isEmpty { return title }
        let base = id.replacingOccurrences(of: ".dc.html", with: "")
        return (base as NSString).deletingPathExtension.isEmpty ? id : (base as NSString).deletingPathExtension
    }

    static func kind(of id: String) -> Kind {
        switch (id as NSString).pathExtension.lowercased() {
        case "html", "htm": .html
        case "png", "jpg", "jpeg", "webp", "gif", "svg": .image
        default: .unknown
        }
    }
}

/// A canvas with its pages and boards (`canvas.get`), in the order a preview walks them.
public struct CanvasDetail: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var pages: [CanvasPageInfo]
    public var boards: [CanvasBoardInfo]
    public var updatedAt: Double
    public var revision: Int
    /// The page it opens on, when its `launch` says one.
    public var launchPage: String?

    enum CodingKeys: String, CodingKey { case id, config, assets, updatedAt, revision }

    public init(id: String, title: String, pages: [CanvasPageInfo], boards: [CanvasBoardInfo], updatedAt: Double = 0, revision: Int = 0) {
        self.id = id
        self.title = title
        self.pages = pages
        self.boards = boards
        self.updatedAt = updatedAt
        self.revision = revision
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        updatedAt = c.number(.updatedAt) ?? 0
        revision = Int(c.number(.revision) ?? 0)
        let config = c.lenient(JSONValue.self, .config) ?? .null
        let assets = c.lenient(JSONValue.self, .assets)?.object ?? [:]
        title = config["title"]?.string ?? ""
        launchPage = config["launch"]?["page"]?.string
        let pageList: [CanvasPageInfo] = (config["pages"]?.array ?? []).compactMap { page in
            guard let id = page["id"]?.string else { return nil }
            return CanvasPageInfo(id: id, name: page["name"]?.string ?? "")
        }
        pages = pageList
        let firstPageID = pageList.first?.id ?? ""
        let raw = config["boards"]?.object ?? [:]
        let listed = (config["order"]?.array ?? []).compactMap(\.string).filter { raw[$0] != nil }
        let rest = raw.keys.filter { !listed.contains($0) }.sorted()
        boards = (listed + rest).compactMap { key in
            guard let board = raw[key] else { return nil }
            let asset = assets[key]
            let kind: CanvasBoardInfo.Kind = asset?["kind"]?.string.flatMap(CanvasBoardInfo.Kind.init(rawValue:)) ?? CanvasBoardInfo.kind(of: key)
            return CanvasBoardInfo(id: key, title: board["title"]?.string, pageID: board["page"]?.string ?? firstPageID,
                                   x: board["x"]?.number ?? 0, y: board["y"]?.number ?? 0, width: max(1, board["w"]?.number ?? 1), height: max(1, board["h"]?.number ?? 1),
                                   kind: kind, blank: board["blank"]?.bool ?? false, sha256: asset?["sha256"]?.string, hasSource: asset != nil)
        }
    }

    public var displayTitle: String { title.isEmpty || title == "Untitled" ? "Canvas senza titolo" : title }

    /// A page's boards, as they read on the canvas: by rows from the top, then from the left.
    public func boards(on pageID: String) -> [CanvasBoardInfo] {
        let mine = boards.filter { $0.pageID == pageID }
        return mine.sorted { a, b in
            // Boards whose tops are within half a board of each other are one row.
            if abs(a.y - b.y) > min(a.height, b.height) / 2 { return a.y < b.y }
            if a.x != b.x { return a.x < b.x }
            return a.id < b.id
        }
    }

    /// The pages that have something to show, else every page.
    public var shownPages: [CanvasPageInfo] {
        let withBoards = pages.filter { page in boards.contains { $0.pageID == page.id } }
        return withBoards.isEmpty ? pages : withBoards
    }

    /// The page to open on: its `launch`'s, else the first with boards.
    public var firstPage: CanvasPageInfo? {
        if let launchPage, let page = shownPages.first(where: { $0.id == launchPage }) { return page }
        return shownPages.first
    }
}

/// A page an agent showed in a chat (packages/contracts/src/visual.ts `VisualRef`): a widget alone
/// (`show_widget`) or a board of a canvas (`canvas_show`).
public struct VisualRef: Decodable, Hashable, Sendable {
    /// "widget", "board" or "app".
    public var kind: String
    public var artifactID: String?
    public var board: String?
    public var sha256: String
    /// The width it was laid out at, in CSS pixels, and its measured height.
    public var width: Double
    public var height: Double?
    public var posterDark: String?
    public var posterLight: String?
    public var title: String?
    /// It threw errors and drew nothing.
    public var empty: Bool

    enum CodingKeys: String, CodingKey { case kind, artifactId, board, sha256, width, height, posters, title, empty }

    public init(kind: String = "widget", artifactID: String? = nil, board: String? = nil, sha256: String, width: Double = 1008, height: Double? = nil, posterDark: String? = nil, posterLight: String? = nil, title: String? = nil) {
        self.kind = kind
        self.artifactID = artifactID
        self.board = board
        self.sha256 = sha256
        self.width = width
        self.height = height
        self.posterDark = posterDark
        self.posterLight = posterLight
        self.title = title
        empty = false
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = c.lenient(String.self, .kind) ?? "widget"
        artifactID = c.lenient(String.self, .artifactId)
        board = c.lenient(String.self, .board)
        sha256 = try c.decode(String.self, forKey: .sha256)
        width = c.number(.width) ?? 1008
        height = c.number(.height)
        let posters = c.lenient(JSONValue.self, .posters)
        posterDark = posters?["dark"]?.string
        posterLight = posters?["light"]?.string
        title = c.lenient(String.self, .title)
        empty = c.lenient(Bool.self, .empty) ?? false
    }

    /// Its still for a theme, the other theme's when that one was never taken.
    public func poster(dark: Bool) -> String? { dark ? (posterDark ?? posterLight) : (posterLight ?? posterDark) }
    public var aspect: Double? { height.flatMap { $0 > 0 && width > 0 ? width / $0 : nil } }
}

/// One widget as the gallery shows it (`WidgetEntry`): the page, and the chat that showed it.
public struct WidgetEntry: Decodable, Hashable, Sendable, Identifiable {
    public var itemID: String
    public var conversationID: String
    public var seq: Double
    public var createdAt: Double?
    public var visual: VisualRef
    public var chatTitle: String
    public var provider: ProviderID?
    public var cwd: String?
    public var isBot: Bool
    public var archived: Bool
    public var id: String { itemID }

    enum CodingKeys: String, CodingKey { case itemId, conversationId, seq, createdAt, visual, chat }

    public init(itemID: String, conversationID: String, seq: Double = 0, createdAt: Double? = nil, visual: VisualRef, chatTitle: String = "", provider: ProviderID? = nil, cwd: String? = nil, isBot: Bool = false) {
        self.itemID = itemID
        self.conversationID = conversationID
        self.seq = seq
        self.createdAt = createdAt
        self.visual = visual
        self.chatTitle = chatTitle
        self.provider = provider
        self.cwd = cwd
        self.isBot = isBot
        archived = false
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        itemID = try c.decode(String.self, forKey: .itemId)
        conversationID = try c.decode(String.self, forKey: .conversationId)
        seq = c.number(.seq) ?? 0
        createdAt = c.number(.createdAt)
        visual = try c.decode(VisualRef.self, forKey: .visual)
        let chat = c.lenient(JSONValue.self, .chat)
        chatTitle = chat?["title"]?.string ?? ""
        provider = chat?["provider"]?.string.map { ProviderID($0) }
        cwd = chat?["cwd"]?.string
        isBot = chat?["bot"]?.bool ?? false
        archived = chat?["archived"]?.bool ?? false
    }

    public var displayTitle: String {
        if let title = visual.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty { return title }
        return chatTitle.isEmpty ? "Widget" : chatTitle
    }
}

public struct WidgetPage: Decodable, Sendable {
    public var widgets: [WidgetEntry]
    /// The cursor of the next page; nil at the oldest.
    public var next: String?
    enum CodingKeys: String, CodingKey { case widgets, next }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        widgets = c.lossy(WidgetEntry.self, .widgets)
        next = c.lenient(String.self, .next)
    }
}

/// One image of a chat (`media.list`): the person's attachments and what agents read, made or generated.
public struct ChatMedia: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var size: Double
    public var type: String
    public var width: Double?
    public var height: Double?
    /// "user" or "agent".
    public var origin: String
    /// "attached", "read", "created", "generated".
    public var action: String
    public var itemID: String?
    public var createdAt: Double?
    enum CodingKeys: String, CodingKey { case id, name, size, type, width, height, origin, action, itemId, createdAt }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(String.self, .name) ?? ""
        size = c.number(.size) ?? 0
        type = c.lenient(String.self, .type) ?? ""
        width = c.number(.width)
        height = c.number(.height)
        origin = c.lenient(String.self, .origin) ?? "user"
        action = c.lenient(String.self, .action) ?? "attached"
        itemID = c.lenient(String.self, .itemId)
        createdAt = c.number(.createdAt)
    }
}

/// A prompt sent once to Immagini, with its outputs (`imagine.list`); the outputs live in the
/// attachment store and are read by their id.
public struct ImagineGeneration: Decodable, Hashable, Sendable, Identifiable {
    public struct Output: Decodable, Hashable, Sendable, Identifiable {
        public var id: String
        public var name: String
        public var type: String
        public var size: Double
        public var width: Double?
        public var height: Double?
        enum CodingKeys: String, CodingKey { case id, name, type, size, width, height }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            name = c.lenient(String.self, .name) ?? ""
            type = c.lenient(String.self, .type) ?? ""
            size = c.number(.size) ?? 0
            width = c.number(.width)
            height = c.number(.height)
        }
    }

    public var id: String
    public var prompt: String
    public var model: String
    /// "running", "done", "failed", "cancelled".
    public var status: String
    public var outputs: [Output]
    public var createdAt: Double
    enum CodingKeys: String, CodingKey { case id, prompt, model, status, outputs, createdAt }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        prompt = c.lenient(String.self, .prompt) ?? ""
        model = c.lenient(String.self, .model) ?? ""
        status = c.lenient(String.self, .status) ?? ""
        outputs = c.lossy(Output.self, .outputs)
        createdAt = c.number(.createdAt) ?? 0
    }
}

/// One picture or video of the Media grid: a chat's, or one made in Immagini.
public struct MediaItem: Identifiable, Hashable, Sendable {
    public enum Source: Hashable, Sendable {
        case chat(conversationID: String, title: String)
        /// Made in Immagini, from this prompt.
        case generated(prompt: String, model: String)
    }

    public var computerID: String
    public var computerName: String
    /// Its id in the Computer's attachment store.
    public var attachmentID: String
    public var name: String
    public var type: String
    public var size: Double
    public var width: Double?
    public var height: Double?
    public var createdAt: Double
    public var source: Source
    /// Brought by an agent (read, made, generated) rather than attached by the person.
    public var byAgent: Bool

    public var id: String { "\(computerID)/\(attachmentID)" }
    public var isVideo: Bool { type.hasPrefix("video/") }
    public var isImage: Bool { type.hasPrefix("image/") }
    public var aspect: Double? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        return width / height
    }

    /// The chat it belongs to, when it is a chat's.
    public var chat: ChatRef? {
        if case .chat(let id, _) = source { return ChatRef(computerID: computerID, conversationID: id) }
        return nil
    }

    /// Where it comes from, in a few words.
    public var origin: String {
        switch source {
        case .chat(_, let title): title.isEmpty ? "Chat" : title
        case .generated(let prompt, _): prompt.isEmpty ? "Immagini" : prompt
        }
    }

    /// «2048 × 1536 · 1,2 MB»: what is known of it.
    public var facts: String {
        var parts: [String] = []
        if let width, let height { parts.append("\(Int(width)) × \(Int(height))") }
        if size > 0 { parts.append(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)) }
        return parts.joined(separator: " · ")
    }
}

/// A file of a Computer's core read over HTTP with its credential.
public enum CoreFile: Hashable, Sendable {
    case attachment(String)
    /// A JPEG of at most 768 px beside an image attachment; the original when none can be made.
    case thumbnail(String)
    /// A board's source: an HTML page or an image. `hash` reads its immutable copy.
    case canvasAsset(canvas: String, board: String, hash: String?)
    case canvasPreview(canvas: String, file: String)
    case widgetPoster(String)
    /// A widget's page as the chat shows it.
    case widget(sha256: String)

    static func segment(_ text: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return text.addingPercentEncoding(withAllowedCharacters: allowed) ?? text
    }

    /// Its path on the core, as packages/shared/src/core-routes.ts matches it.
    public var path: String {
        switch self {
        case .attachment(let id): "/attachments/\(Self.segment(id))"
        case .thumbnail(let id): "/attachments/\(Self.segment(id))/thumb"
        case .canvasAsset(let canvas, let board, _): "/canvas/\(Self.segment(canvas))/assets/\(Self.segment(board))"
        case .canvasPreview(let canvas, let file): "/canvas/\(Self.segment(canvas))/previews/\(Self.segment(file))"
        case .widgetPoster(let file): "/widgets/posters/\(Self.segment(file))"
        case .widget(let sha256): "/widgets/\(Self.segment(sha256)).html"
        }
    }

    /// Its query: a board's hash, and `bridge=1` for a page shown as the chat shows it (the core
    /// then puts the person's theme and both colour schemes first in its head).
    public func query(bridge: Bool = false) -> [URLQueryItem] {
        var items: [URLQueryItem] = []
        if case .canvasAsset(_, _, let hash?) = self { items.append(URLQueryItem(name: "hash", value: hash)) }
        if bridge { items.append(URLQueryItem(name: "bridge", value: "1")) }
        return items
    }

    /// A key for a cache of what it answers.
    public var cacheKey: String { path + (query().first.map { "?\($0.value ?? "")" } ?? "") }
}

extension VisualRef {
    /// The page it shows, on the core: a widget's own page, or the board's source at the hash shown.
    public var file: CoreFile? {
        switch kind {
        case "widget": return .widget(sha256: sha256)
        case "board":
            guard let artifactID, let board else { return nil }
            return .canvasAsset(canvas: artifactID, board: board, hash: sha256)
        default: return nil
        }
    }
}
