import Foundation

// The Artefatti tab's lists: every connected Mac's Spazio pages, canvases, the widgets its chats
// showed, and media, as one view with a filter (Tutti, Pagine, Canvas, Media), a Mac filter and a
// search. Pure functions of what each Computer published.

/// The tab's filter.
public enum ArtifactFilter: String, CaseIterable, Identifiable, Sendable {
    case all, pages, canvas, media
    public var id: String { rawValue }
    public var label: String {
        switch self {
        case .all: "Tutti"
        case .pages: "Pagine"
        case .canvas: "Canvas"
        case .media: "Media"
        }
    }
    public var symbol: String {
        switch self {
        case .all: "square.stack.3d.up"
        case .pages: "doc.text"
        case .canvas: "rectangle.3.group"
        case .media: "photo.on.rectangle"
        }
    }
}

/// One Computer's part of the Artefatti tab.
public struct ComputerArtifacts: Sendable {
    public var computerID: String
    public var computerName: String
    public var pages: [SpazioPageSummary]
    public var canvases: [CanvasSummary]
    public var widgets: [WidgetEntry]
    public var media: [MediaItem]

    public init(computerID: String, computerName: String, pages: [SpazioPageSummary] = [], canvases: [CanvasSummary] = [], widgets: [WidgetEntry] = [], media: [MediaItem] = []) {
        self.computerID = computerID
        self.computerName = computerName
        self.pages = pages
        self.canvases = canvases
        self.widgets = widgets
        self.media = media
    }
}

/// A page with the Computer it lives on.
public struct PageEntry: Identifiable, Hashable, Sendable {
    public var computerID: String
    public var computerName: String
    public var page: SpazioPageSummary
    public var id: String { "\(computerID)/\(page.id)" }
    public var ref: PageRef { PageRef(computerID: computerID, pageID: page.id) }
}

/// What opens a page: its Computer and its id.
public struct PageRef: Hashable, Sendable, Codable {
    public var computerID: String
    public var pageID: String
    public init(computerID: String, pageID: String) {
        self.computerID = computerID
        self.pageID = pageID
    }
}

/// A canvas, or a widget a chat showed, with its Computer: the Canvas filter's cards.
public struct BoardEntry: Identifiable, Hashable, Sendable {
    public enum Content: Hashable, Sendable {
        case canvas(CanvasSummary)
        case widget(WidgetEntry)
    }

    public var computerID: String
    public var computerName: String
    public var content: Content

    public var id: String {
        switch content {
        case .canvas(let canvas): "\(computerID)/canvas/\(canvas.id)"
        case .widget(let widget): "\(computerID)/widget/\(widget.itemID)"
        }
    }

    public var title: String {
        switch content {
        case .canvas(let canvas): canvas.displayTitle
        case .widget(let widget): widget.displayTitle
        }
    }

    public var updatedAt: Double {
        switch content {
        case .canvas(let canvas): canvas.updatedAt
        case .widget(let widget): widget.createdAt ?? 0
        }
    }

    public var pinned: Bool {
        if case .canvas(let canvas) = content { return canvas.pinned }
        return false
    }

    /// «3 tavole · 2 pagine», or the chat a widget was shown in.
    public var detail: String {
        switch content {
        case .canvas(let canvas):
            var parts = [canvas.boards == 1 ? "1 tavola" : "\(canvas.boards) tavole"]
            if canvas.pages > 1 { parts.append("\(canvas.pages) pagine") }
            if canvas.notes > 0 { parts.append(canvas.notes == 1 ? "1 nota" : "\(canvas.notes) note") }
            return parts.joined(separator: " · ")
        case .widget(let widget):
            return widget.chatTitle.isEmpty ? "Widget di una chat" : widget.chatTitle
        }
    }

    public var isWidget: Bool {
        if case .widget = content { return true }
        return false
    }
}

/// The lists as the tab draws them.
public struct ArtifactsView: Sendable {
    public var pages: [PageEntry]
    public var boards: [BoardEntry]
    public var media: [MediaItem]
    public var isEmpty: Bool { pages.isEmpty && boards.isEmpty && media.isEmpty }
    public var count: Int { pages.count + boards.count + media.count }
}

public enum ArtifactLists {
    static func words(_ query: String) -> [String] {
        query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
    }

    /// The pages of the Computers given: pinned first, then by their last change. Sottopagine are
    /// reached from the page they sit in, so only top pages are listed, unless a search finds one.
    public static func pages(_ computers: [ComputerArtifacts], query: String = "") -> [PageEntry] {
        let words = words(query)
        var out: [PageEntry] = []
        for computer in computers {
            for page in computer.pages {
                let shown = words.isEmpty ? page.parentID == nil : SpazioDocument.matches(page, words: words)
                if shown { out.append(PageEntry(computerID: computer.computerID, computerName: computer.computerName, page: page)) }
            }
        }
        return out.sorted { a, b in
            if a.page.pinned != b.page.pinned { return a.page.pinned }
            if a.page.updatedAt != b.page.updatedAt { return a.page.updatedAt > b.page.updatedAt }
            return a.id < b.id
        }
    }

    /// Canvases and widgets together: pinned canvases first, then the newest. A widget that shows a
    /// board of a canvas listed here is that canvas, not a card of its own; one that drew nothing,
    /// an app's page, and the widgets of archived chats are left out.
    public static func boards(_ computers: [ComputerArtifacts], query: String = "") -> [BoardEntry] {
        let words = words(query)
        var out: [BoardEntry] = []
        for computer in computers {
            let canvases = Set(computer.canvases.map(\.id))
            var seen = Set<String>()
            for canvas in computer.canvases {
                out.append(BoardEntry(computerID: computer.computerID, computerName: computer.computerName, content: .canvas(canvas)))
            }
            for widget in computer.widgets {
                guard !widget.visual.empty, !widget.archived, widget.visual.file != nil else { continue }
                if widget.visual.kind == "board", let artifact = widget.visual.artifactID, canvases.contains(artifact) { continue }
                // The same page shown again in the same chat is one card.
                guard seen.insert("\(widget.conversationID)/\(widget.visual.sha256)").inserted else { continue }
                out.append(BoardEntry(computerID: computer.computerID, computerName: computer.computerName, content: .widget(widget)))
            }
        }
        if !words.isEmpty {
            out = out.filter { entry in
                let hay = [entry.title, entry.detail, entry.computerName].joined(separator: "\n").lowercased()
                return words.allSatisfy { hay.contains($0) }
            }
        }
        return out.sorted { a, b in
            if a.pinned != b.pinned { return a.pinned }
            if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
            return a.id < b.id
        }
    }

    /// Every picture and video, newest first, each once per Computer.
    public static func media(_ computers: [ComputerArtifacts], query: String = "") -> [MediaItem] {
        let words = words(query)
        var seen = Set<String>()
        var out: [MediaItem] = []
        for computer in computers {
            for item in computer.media where seen.insert(item.id).inserted {
                if !words.isEmpty {
                    let hay = [item.name, item.origin, item.computerName].joined(separator: "\n").lowercased()
                    guard words.allSatisfy({ hay.contains($0) }) else { continue }
                }
                out.append(item)
            }
        }
        return out.sorted { a, b in
            if a.createdAt != b.createdAt { return a.createdAt > b.createdAt }
            return a.id < b.id
        }
    }

    /// What the tab shows for a filter, a Mac (nil: every one) and a search.
    public static func view(_ computers: [ComputerArtifacts], filter: ArtifactFilter, on computerID: String? = nil, query: String = "") -> ArtifactsView {
        let scope = computers.filter { computerID == nil || $0.computerID == computerID }
        return ArtifactsView(
            pages: filter == .all || filter == .pages ? pages(scope, query: query) : [],
            boards: filter == .all || filter == .canvas ? boards(scope, query: query) : [],
            media: filter == .all || filter == .media ? media(scope, query: query) : []
        )
    }

    /// A Computer's media from what its core answered: the Immagini library's finished outputs and
    /// each chat's images, one entry per attachment (a chat's wins: it says where it was used).
    public static func mediaItems(computerID: String, computerName: String, generations: [ImagineGeneration], chats: [(conversation: Conversation, media: [ChatMedia])]) -> [MediaItem] {
        var out: [MediaItem] = []
        var seen = Set<String>()
        for (conversation, media) in chats {
            for file in media where seen.insert(file.id).inserted {
                out.append(MediaItem(computerID: computerID, computerName: computerName, attachmentID: file.id, name: file.name, type: file.type, size: file.size,
                                     width: file.width, height: file.height, createdAt: file.createdAt ?? conversation.updatedAt,
                                     source: .chat(conversationID: conversation.id, title: conversation.bot?.name ?? conversation.displayTitle), byAgent: file.origin == "agent"))
            }
        }
        for generation in generations where generation.status == "done" || !generation.outputs.isEmpty {
            for output in generation.outputs where seen.insert(output.id).inserted {
                out.append(MediaItem(computerID: computerID, computerName: computerName, attachmentID: output.id, name: output.name, type: output.type, size: output.size,
                                     width: output.width, height: output.height, createdAt: generation.createdAt,
                                     source: .generated(prompt: generation.prompt, model: generation.model), byAgent: true))
            }
        }
        return out.sorted { $0.createdAt > $1.createdAt }
    }

    /// The chats whose images are read for the Media grid: the most recent that are rows of their
    /// own (never a chat an agent started under another), at most `limit`.
    public static func mediaChats(_ conversations: [Conversation], limit: Int) -> [Conversation] {
        Array(conversations.filter { !$0.isHiddenStarted && $0.botDeletedAt == nil }.sorted { $0.updatedAt > $1.updatedAt }.prefix(max(0, limit)))
    }
}
